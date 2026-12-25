import Foundation

/// A `URLProtocol` that serves canned responses and records the requests (and
/// their bodies) the client sent, so the networking layer can be tested without
/// a real server. Handles redirects: returning a 3xx with a `Location` header
/// makes `URLSession` follow it through the task delegate.
final class StubURLProtocol: URLProtocol {
	struct Stub {
		let status: Int
		let headers: [String: String]
		let body: Data
		private(set) var heldUntil: DispatchSemaphore?
		private(set) var releases: DispatchSemaphore?
		private(set) var answersWhenRefused = false
		private(set) var storagePolicy: URLCache.StoragePolicy = .notAllowed

		init(status: Int, headers: [String: String] = ["Content-Type": "application/vnd.siren+json"], body: Data = Data()) {
			self.status = status
			self.headers = headers
			self.body = body
		}

		func held(until gate: DispatchSemaphore) -> Stub {
			var copy = self
			copy.heldUntil = gate
			return copy
		}

		func releasing(_ gate: DispatchSemaphore) -> Stub {
			var copy = self
			copy.releases = gate
			return copy
		}

		func storable() -> Stub {
			var copy = self
			copy.storagePolicy = .allowedInMemoryOnly
			return copy
		}

		static func json(_ status: Int, _ string: String) -> Stub {
			Stub(status: status, body: Data(string.utf8))
		}

		static func redirect(to location: String, status: Int = 303) -> Stub {
			Stub(status: status, headers: ["Location": location])
		}

		static func unfollowedRedirect(to location: String, status: Int = 303) -> Stub {
			var stub = redirect(to: location, status: status)
			stub.answersWhenRefused = true
			return stub
		}
	}

	struct Record {
		let request: URLRequest
		let body: Data
	}

	private static let lock = NSLock()
	private static var handler: ((URLRequest, Data) throws -> Stub)?
	private static var captured: [Record] = []

	static func setHandler(_ handler: @escaping (URLRequest, Data) throws -> Stub) {
		lock.lock(); defer { lock.unlock() }
		self.handler = handler
	}

	static func reset() {
		lock.lock(); defer { lock.unlock() }
		handler = nil
		captured = []
	}

	static var records: [Record] {
		lock.lock(); defer { lock.unlock() }
		return captured
	}

	static func records(path: String) -> [Record] {
		records.filter { $0.request.url?.path == path }
	}

	// MARK: URLProtocol

	override class func canInit(with request: URLRequest) -> Bool { true }
	override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

	private var stopped = false

	override func startLoading() {
		let body = StubURLProtocol.readBody(request)
		StubURLProtocol.lock.lock()
		StubURLProtocol.captured.append(Record(request: request, body: body))
		let handler = StubURLProtocol.handler
		StubURLProtocol.lock.unlock()

		if request.cachePolicy == .returnCacheDataDontLoad, let storedCopy = cachedResponse {
			client?.urlProtocol(self, didReceive: storedCopy.response, cacheStoragePolicy: .notAllowed)
			client?.urlProtocol(self, didLoad: storedCopy.data)
			client?.urlProtocolDidFinishLoading(self)
			return
		}
		guard let handler, let url = request.url else {
			client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
			return
		}
		do {
			let stub = try handler(request, body)
			guard let gate = stub.heldUntil else { return deliver(stub, for: url) }
			DispatchQueue.global().async { [self] in
				_ = gate.wait(timeout: .now() + 2)
				deliver(stub, for: url)
			}
		} catch {
			client?.urlProtocol(self, didFailWithError: error)
		}
	}

	private func deliver(_ stub: Stub, for url: URL) {
		defer { stub.releases?.signal() }
		guard !stopped else { return }
		let response = HTTPURLResponse(
			url: url,
			statusCode: stub.status,
			httpVersion: "HTTP/1.1",
			headerFields: stub.headers
		)!
		// URLSession only routes a custom protocol's response through the
		// redirect machinery (willPerformHTTPRedirection, then a fresh load
		// of the new request) when the protocol signals wasRedirectedTo;
		// a 3xx delivered via didReceive is treated as the final response.
		if (300...399).contains(stub.status), let location = stub.headers["Location"],
			let redirectURL = URL(string: location, relativeTo: url) {
			client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: redirectURL), redirectResponse: response)
			guard stub.answersWhenRefused else { return }
		}
		client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: stub.storagePolicy)
		if !stub.body.isEmpty { client?.urlProtocol(self, didLoad: stub.body) }
		client?.urlProtocolDidFinishLoading(self)
	}

	override func stopLoading() { stopped = true }

	/// `URLSession` moves `httpBody` into `httpBodyStream` by the time a protocol
	/// sees the request, so read the stream to capture POST bodies.
	private static func readBody(_ request: URLRequest) -> Data {
		if let body = request.httpBody { return body }
		guard let stream = request.httpBodyStream else { return Data() }
		stream.open()
		defer { stream.close() }
		var data = Data()
		let bufferSize = 4096
		var buffer = [UInt8](repeating: 0, count: bufferSize)
		while stream.hasBytesAvailable {
			let read = stream.read(&buffer, maxLength: bufferSize)
			if read <= 0 { break }
			data.append(buffer, count: read)
		}
		return data
	}
}

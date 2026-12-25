import Foundation

typealias SleepSeconds = (TimeInterval) async throws -> Void

@MainActor
final class MediaUploadTransfer {
	typealias MakeSession = (URLSessionConfiguration, URLSessionDelegate) -> URLSession

	private static let secondsBetweenCancels: TimeInterval = 30

	private final class OpenSession {
		let session: URLSession
		var onProgress: (Double) -> Void = { _ in }
		var outcome: StorageAnswer?
		var isCancelled = false
		var eventsDelivered = false
		var waitingForAnswer: [AsyncStream<StorageAnswer>.Continuation] = []
		var waitingForEvents: [AsyncStream<Void>.Continuation] = []

		init(session: URLSession) {
			self.session = session
		}

		func give(_ answer: StorageAnswer) {
			outcome = answer
			waitingForAnswer.forEach { $0.yield(answer); $0.finish() }
			waitingForAnswer = []
			endWakes()
		}

		func endWakes() {
			waitingForEvents.forEach { $0.finish() }
			waitingForEvents = []
		}
	}

	private let store: MediaUploadJobStore
	private let appGroupId: String
	private let sleep: SleepSeconds
	private let makeSession: MakeSession
	private var sessions: [MediaUploadSessionName: OpenSession] = [:]
	private var heard: [MediaUploadSessionName: StorageAnswer] = [:]

	init(store: MediaUploadJobStore, appGroupId: String, sleep: @escaping SleepSeconds, makeSession: @escaping MakeSession) {
		self.store = store
		self.appGroupId = appGroupId
		self.sleep = sleep
		self.makeSession = makeSession
	}

	func send(_ job: MediaUploadJob, body: URL, onProgress: @escaping (Double) -> Void) async throws -> StorageAnswer {
		guard let address = job.storageHref, let contentType = job.contentType else { return .broken }
		var request = URLRequest(url: address)
		request.httpMethod = "POST"
		request.setValue(contentType, forHTTPHeaderField: "Content-Type")
		let open = open(MediaUploadSessionName(id: job.id, attempt: job.attempt))
		open.onProgress = onProgress
		open.session.uploadTask(with: request, fromFile: body).resume()
		return try await answer(from: open)
	}

	func attach(
		_ id: MediaUploadId, attempt: Int, onProgress: @escaping (Double) -> Void
	) async throws -> StorageAnswer? {
		let name = MediaUploadSessionName(id: id, attempt: attempt)
		if let answer = heard[name] { return answer }
		let open = open(name)
		open.onProgress = onProgress
		let tasks = await open.session.allTasks
		if let outcome = open.outcome { return outcome }
		guard tasks.contains(where: { $0.state == .running }) else {
			open.session.finishTasksAndInvalidate()
			return nil
		}
		return try await answer(from: open)
	}

	func eventsDelivered(sessionIdentifier: String) async {
		guard let name = MediaUploadSessionName(identifier: sessionIdentifier), heard[name] == nil else { return }
		let open = open(name)
		if open.eventsDelivered {
			open.eventsDelivered = false
			return
		}
		let (events, continuation) = AsyncStream<Void>.makeStream()
		open.waitingForEvents.append(continuation)
		for await _ in events {}
	}

	func cancel(_ id: MediaUploadId, attempt: Int) {
		let name = MediaUploadSessionName(id: id, attempt: attempt)
		let wasOpen = sessions[name] != nil
		let open = open(name)
		open.isCancelled = true
		guard !wasOpen else { return open.session.invalidateAndCancel() }
		Task {
			_ = await open.session.allTasks
			open.session.invalidateAndCancel()
		}
	}

	private func answer(from open: OpenSession) async throws -> StorageAnswer {
		let (answers, continuation) = AsyncStream<StorageAnswer>.makeStream()
		open.waitingForAnswer.append(continuation)
		for await answer in answers { return answer }
		throw CancellationError()
	}

	private func open(_ name: MediaUploadSessionName) -> OpenSession {
		if let open = sessions[name] { return open }
		let delegate = MediaUploadSessionDelegate(name: name, store: store) { event in
			DispatchQueue.main.async { MainActor.assumeIsolated { self.hear(event, from: name) } }
		}
		let opened = OpenSession(session: makeSession(configuration(for: name), delegate))
		sessions[name] = opened
		return opened
	}

	private func configuration(for name: MediaUploadSessionName) -> URLSessionConfiguration {
		let configuration = URLSessionConfiguration.background(withIdentifier: name.identifier)
		configuration.sharedContainerIdentifier = appGroupId
		configuration.isDiscretionary = false
		configuration.sessionSendsLaunchEvents = true
		configuration.httpCookieStorage = nil
		configuration.httpShouldSetCookies = false
		configuration.urlCredentialStorage = nil
		configuration.urlCache = nil
		return configuration
	}

	private func hear(_ event: MediaUploadSessionDelegate.Event, from name: MediaUploadSessionName) {
		guard let open = sessions[name] else { return }
		switch event {
		case .progress(let fraction):
			open.onProgress(fraction)
		case .answer(let answer):
			if answer != .busyElsewhere { heard[name] = answer }
			open.give(answer)
		case .eventsDelivered:
			open.eventsDelivered = open.waitingForEvents.isEmpty
			open.endWakes()
		case .invalid(let answer):
			sessions[name] = nil
			if open.outcome == nil { open.give(answer ?? .broken) }
			open.endWakes()
			if open.isCancelled, open.outcome == .busyElsewhere { cancelLater(name) }
		}
	}

	private func cancelLater(_ name: MediaUploadSessionName) {
		Task {
			try? await sleep(Self.secondsBetweenCancels)
			cancel(name.id, attempt: name.attempt)
		}
	}
}

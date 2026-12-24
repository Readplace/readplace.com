import Foundation

enum StorageAnswer: Equatable {
	case answered(Int)
	case busyElsewhere
	case broken
}

struct MediaUploadSessionName: Hashable {
	private static let prefix = "com.readplace.ShareExtension.media."

	let id: MediaUploadId
	let attempt: Int

	static func isOurs(_ identifier: String) -> Bool { identifier.hasPrefix(prefix) }

	init(id: MediaUploadId, attempt: Int) {
		self.id = id
		self.attempt = attempt
	}

	init?(identifier: String) {
		guard Self.isOurs(identifier) else { return nil }
		let parts = identifier.dropFirst(Self.prefix.count).split(separator: ".")
		guard parts.count == 2, let attempt = Int(parts[1]) else { return nil }
		self.init(id: MediaUploadId(raw: String(parts[0])), attempt: attempt)
	}

	var identifier: String { "\(Self.prefix)\(id.raw).\(attempt)" }
}

final class MediaUploadSessionDelegate: NSObject, URLSessionDataDelegate {
	enum Event: Equatable {
		case progress(Double)
		case answer(StorageAnswer)
		case eventsDelivered
		case invalid(StorageAnswer?)
	}

	private let name: MediaUploadSessionName
	private let store: MediaUploadJobStore
	private let onEvent: (Event) -> Void

	init(name: MediaUploadSessionName, store: MediaUploadJobStore, onEvent: @escaping (Event) -> Void) {
		self.name = name
		self.store = store
		self.onEvent = onEvent
	}

	func urlSession(
		_ session: URLSession,
		task: URLSessionTask,
		didSendBodyData bytesSent: Int64,
		totalBytesSent: Int64,
		totalBytesExpectedToSend: Int64
	) {
		onEvent(.progress(Double(totalBytesSent) / Double(max(1, totalBytesExpectedToSend))))
	}

	func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
		let answer = Self.answer(to: task.response, error: error)
		if answer == .answered(201) { store.markReceived(name.id, attempt: name.attempt) }
		onEvent(.answer(answer))
		session.finishTasksAndInvalidate()
	}

	func urlSession(_ session: URLSession, didBecomeInvalidWithError error: Error?) {
		onEvent(.invalid(Self.isInUseElsewhere(error) ? .busyElsewhere : nil))
	}

	func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
		onEvent(.eventsDelivered)
	}

	private static func answer(to response: URLResponse?, error: Error?) -> StorageAnswer {
		if isInUseElsewhere(error) { return .busyElsewhere }
		guard error == nil, let status = (response as? HTTPURLResponse)?.statusCode else { return .broken }
		return status == 201 || (400...599).contains(status) ? .answered(status) : .broken
	}

	private static func isInUseElsewhere(_ error: Error?) -> Bool {
		(error as? URLError)?.code == .backgroundSessionInUseByAnotherProcess
	}
}

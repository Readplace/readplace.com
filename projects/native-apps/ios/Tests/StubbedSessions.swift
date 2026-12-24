import Foundation
import XCTest
@testable import Readplace

final class StubbedSessions {
	private(set) var configurations: [URLSessionConfiguration] = []
	private(set) var delegates: [MediaUploadSessionDelegate] = []
	private(set) var sessions: [URLSession] = []

	func make(_ configuration: URLSessionConfiguration, _ delegate: URLSessionDelegate) -> URLSession {
		let session = URLSession(configuration: TestSupport.stubbedConfiguration(), delegate: delegate, delegateQueue: nil)
		configurations.append(configuration)
		delegates += [delegate].compactMap { $0 as? MediaUploadSessionDelegate }
		sessions.append(session)
		return session
	}

	func reportInUseElsewhere(_ index: Int) {
		delegates[index].urlSession(sessions[index], didBecomeInvalidWithError: URLError(.backgroundSessionInUseByAnotherProcess))
	}
}

@MainActor
final class SleepRecorder {
	private(set) var slept: [TimeInterval] = []
	private var held: [AsyncStream<Void>.Continuation] = []

	func sleep(_ seconds: TimeInterval) async throws {
		slept.append(seconds)
		let (stream, continuation) = AsyncStream<Void>.makeStream()
		held.append(continuation)
		for await _ in stream {}
		try Task.checkCancellation()
	}

	func wake() {
		held.forEach { $0.finish() }
		held = []
	}
}

extension XCTestCase {
	@MainActor
	func waitUntil(_ what: String, line: UInt = #line, _ condition: @escaping () -> Bool) async {
		for _ in 0..<500 {
			if condition() { return }
			try? await Task.sleep(nanoseconds: 10_000_000)
		}
		XCTFail("never happened: \(what)", line: line)
	}
}

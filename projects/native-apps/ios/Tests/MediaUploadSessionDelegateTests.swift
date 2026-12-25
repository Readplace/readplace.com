import XCTest
@testable import Readplace

final class MediaUploadSessionDelegateTests: XCTestCase {
	private let store = MediaUploadJobStore(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
	private let idle = URLSession(configuration: .ephemeral)
	private let address = URL(string: UploadFixtures.storageAddress)!

	override func tearDown() {
		StubURLProtocol.reset()
		super.tearDown()
	}

	private final class Heard {
		private let lock = NSLock()
		private var stored: [MediaUploadSessionDelegate.Event] = []

		var events: [MediaUploadSessionDelegate.Event] {
			lock.lock(); defer { lock.unlock() }
			return stored
		}

		func hear(_ event: MediaUploadSessionDelegate.Event) {
			lock.lock(); defer { lock.unlock() }
			stored.append(event)
		}
	}

	private func sendingJob(attempt: Int) throws -> MediaUploadId {
		let claim = try store.create(accountEpoch: "", fileName: "a.mp3", byteLength: 4, now: Date())
		try store.update(claim, now: Date()) { $0.attempt = attempt; $0.move(to: .sending) }
		return claim.id
	}

	private func events(
		for id: MediaUploadId = MediaUploadId(raw: "one"), attempt: Int = 1, answering handler: @escaping () throws -> StubURLProtocol.Stub
	) -> [MediaUploadSessionDelegate.Event] {
		StubURLProtocol.setHandler { _, _ in try handler() }
		let heard = Heard()
		let ended = expectation(description: "the session ends")
		let delegate = MediaUploadSessionDelegate(name: MediaUploadSessionName(id: id, attempt: attempt), store: store) { event in
			heard.hear(event)
			if case .invalid = event { ended.fulfill() }
		}
		let session = URLSession(configuration: TestSupport.stubbedConfiguration(), delegate: delegate, delegateQueue: nil)
		session.dataTask(with: address).resume()
		wait(for: [ended], timeout: 5)
		return heard.events
	}

	func testACreatedAnswerIsGiven() {
		XCTAssertEqual(events { StubURLProtocol.Stub(status: 201) }, [.answer(.answered(201)), .invalid(nil)])
	}

	func testARefusedFormIsGiven() {
		XCTAssertEqual(events { StubURLProtocol.Stub(status: 403) }, [.answer(.answered(403)), .invalid(nil)])
	}

	func testAStorageFailureIsGiven() {
		XCTAssertEqual(events { StubURLProtocol.Stub(status: 503) }, [.answer(.answered(503)), .invalid(nil)])
	}

	func testAnAnswerStorageNeverGivesIsBroken() {
		XCTAssertEqual(events { StubURLProtocol.Stub(status: 200) }, [.answer(.broken), .invalid(nil)])
	}

	func testALostConnectionIsBroken() {
		XCTAssertEqual(events { throw URLError(.networkConnectionLost) }, [.answer(.broken), .invalid(nil)])
	}

	func testASessionInAnotherProcessIsBusyWhicheverWayItIsReported() throws {
		let heard = Heard()
		let delegate = MediaUploadSessionDelegate(
			name: MediaUploadSessionName(id: MediaUploadId(raw: "one"), attempt: 1), store: store, onEvent: heard.hear
		)
		let inUse = URLError(.backgroundSessionInUseByAnotherProcess)

		delegate.urlSession(idle, didBecomeInvalidWithError: inUse)
		delegate.urlSession(idle, task: idle.dataTask(with: address), didCompleteWithError: inUse)

		XCTAssertEqual(heard.events.prefix(2), [.invalid(.busyElsewhere), .answer(.busyElsewhere)])
	}

	func testReportsTheFractionSent() {
		let heard = Heard()
		let delegate = MediaUploadSessionDelegate(
			name: MediaUploadSessionName(id: MediaUploadId(raw: "one"), attempt: 1), store: store, onEvent: heard.hear
		)

		delegate.urlSession(
			idle, task: idle.dataTask(with: address), didSendBodyData: 10, totalBytesSent: 42, totalBytesExpectedToSend: 100
		)
		delegate.urlSessionDidFinishEvents(forBackgroundURLSession: idle)

		XCTAssertEqual(heard.events, [.progress(0.42), .eventsDelivered])
	}

	func testALateAnswerFromTheFirstAttemptChangesNothing() throws {
		let id = try sendingJob(attempt: 2)

		_ = events(for: id, attempt: 1) { StubURLProtocol.Stub(status: 201) }

		XCTAssertEqual(store.load(id)?.state, .sending)
	}

	func testTheRecordSaysReceivedBeforeTheAnswerIsGiven() throws {
		let id = try sendingJob(attempt: 1)
		StubURLProtocol.setHandler { _, _ in StubURLProtocol.Stub(status: 201) }
		let answered = expectation(description: "the answer is given")
		var stateAtAnswer: MediaUploadState?
		let store = store
		let delegate = MediaUploadSessionDelegate(name: MediaUploadSessionName(id: id, attempt: 1), store: store) { event in
			guard event == .answer(.answered(201)) else { return }
			stateAtAnswer = store.load(id)?.state
			answered.fulfill()
		}
		let session = URLSession(configuration: TestSupport.stubbedConfiguration(), delegate: delegate, delegateQueue: nil)

		session.dataTask(with: address).resume()

		wait(for: [answered], timeout: 5)
		XCTAssertEqual(stateAtAnswer, .received)
	}

	func testASessionNameReadsBackFromItsIdentifier() {
		let name = MediaUploadSessionName(id: MediaUploadId(raw: "0f8fad5b-d9cb-469f-a165-70867728950e"), attempt: 3)

		XCTAssertEqual(name.identifier, "com.readplace.ShareExtension.media.0f8fad5b-d9cb-469f-a165-70867728950e.3")
		XCTAssertEqual(MediaUploadSessionName(identifier: name.identifier), name)
	}
}

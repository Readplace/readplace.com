import XCTest
@testable import Readplace

@MainActor
final class MediaUploadTransferTests: XCTestCase {
	private let store = MediaUploadJobStore(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
	private let sessions = StubbedSessions()
	private let sleeper = SleepRecorder()
	private lazy var transfer = MediaUploadTransfer(
		store: store, appGroupId: "group.com.readplace", sleep: sleeper.sleep, makeSession: sessions.make
	)

	override func tearDown() {
		StubURLProtocol.reset()
		super.tearDown()
	}

	private func sendingJob() throws -> MediaUploadJob {
		let claim = try store.create(accountEpoch: "", fileName: "a.mp3", byteLength: 4, now: Date())
		try Data("body".utf8).write(to: store.newBodyURL(for: claim))
		return try store.update(claim, now: Date()) { job in
			job.storageHref = URL(string: UploadFixtures.storageAddress)
			job.contentType = "multipart/form-data; boundary=b"
			job.bodyName = store.newBodyURL(for: claim).lastPathComponent
			job.attempt = 1
			job.move(to: .sending)
		}
	}

	private func body(of job: MediaUploadJob) throws -> URL {
		try XCTUnwrap(store.bodyURL(of: job))
	}

	private func holdStorage() -> DispatchSemaphore {
		let gate = DispatchSemaphore(value: 0)
		StubURLProtocol.setHandler { _, _ in StubURLProtocol.Stub(status: 201).held(until: gate) }
		return gate
	}

	private func startSending(_ job: MediaUploadJob) throws -> Task<StorageAnswer, Error> {
		let body = try body(of: job)
		return Task { try await transfer.send(job, body: body) { _ in } }
	}

	func testTheSessionOutlivesTheCard() async throws {
		StubURLProtocol.setHandler { _, _ in StubURLProtocol.Stub(status: 201) }
		let job = try sendingJob()

		_ = try await transfer.send(job, body: try body(of: job)) { _ in }

		let configuration = try XCTUnwrap(sessions.configurations.first)
		XCTAssertEqual(configuration.identifier, "com.readplace.ShareExtension.media.\(job.id.raw).1")
		XCTAssertEqual(configuration.sharedContainerIdentifier, "group.com.readplace")
		XCTAssertFalse(configuration.isDiscretionary)
		XCTAssertTrue(configuration.sessionSendsLaunchEvents)
		XCTAssertNil(configuration.httpCookieStorage)
		XCTAssertNil(configuration.urlCredentialStorage)
		XCTAssertNil(configuration.urlCache)
	}

	func testStorageGetsNoReadplaceHeader() async throws {
		StubURLProtocol.setHandler { _, _ in StubURLProtocol.Stub(status: 201) }
		let job = try sendingJob()

		let answer = try await transfer.send(job, body: try body(of: job)) { _ in }

		XCTAssertEqual(answer, .answered(201))
		let sent = try XCTUnwrap(StubURLProtocol.records.first).request
		XCTAssertEqual(sent.url?.absoluteString, UploadFixtures.storageAddress)
		XCTAssertEqual(sent.httpMethod, "POST")
		let headers = sent.allHTTPHeaderFields ?? [:]
		XCTAssertEqual(headers["Content-Type"], "multipart/form-data; boundary=b")
		XCTAssertEqual(headers.keys.filter { name in
			["authorization", "cookie"].contains(name.lowercased()) || name.lowercased().hasPrefix("x-readplace")
		}, [])
	}

	func testAJobWithNoStorageAddressIsNeverSent() async throws {
		let claim = try store.create(accountEpoch: "", fileName: "a.mp3", byteLength: 4, now: Date())
		let job = try XCTUnwrap(store.load(claim.id))

		let answer = try await transfer.send(job, body: store.newBodyURL(for: claim)) { _ in }

		XCTAssertEqual(answer, .broken)
		XCTAssertEqual(sessions.sessions.count, 0)
	}

	func testAttachFindsNoTask() async throws {
		let answer = try await transfer.attach(MediaUploadId(raw: "one"), attempt: 1) { _ in }

		XCTAssertNil(answer)
		XCTAssertEqual(sessions.sessions.count, 1)
	}

	func testAttachWaitsForARunningTaskAndShowsItsProgress() async throws {
		let gate = holdStorage()
		let job = try sendingJob()
		let sending = try startSending(job)
		await waitUntil("the task runs") { StubURLProtocol.records.count == 1 }
		var fractions: [Double] = []

		let attached = Task { try await transfer.attach(job.id, attempt: 1) { fractions.append($0) } }
		await waitUntil("progress reaches whoever attached last") { [self] in
			sessions.delegates[0].urlSession(
				sessions.sessions[0], task: sessions.sessions[0].dataTask(with: URL(string: UploadFixtures.storageAddress)!),
				didSendBodyData: 1, totalBytesSent: 1, totalBytesExpectedToSend: 4
			)
			return !fractions.isEmpty
		}
		gate.signal()

		let answer = try await attached.value
		XCTAssertEqual(answer, .answered(201))
		XCTAssertEqual(fractions.first, 0.25)
		_ = try await sending.value
	}

	func testAttachGivesAnAnswerAlreadyHeard() async throws {
		StubURLProtocol.setHandler { _, _ in StubURLProtocol.Stub(status: 403) }
		let job = try sendingJob()
		_ = try await transfer.send(job, body: try body(of: job)) { _ in }

		let answer = try await transfer.attach(job.id, attempt: 1) { _ in }

		XCTAssertEqual(answer, .answered(403))
		XCTAssertEqual(sessions.sessions.count, 1)
	}

	func testABusySessionIsOpenedAgainNextTime() async throws {
		_ = holdStorage()
		let job = try sendingJob()
		let sending = try startSending(job)
		await waitUntil("the session opens") { [self] in sessions.sessions.count == 1 }

		sessions.reportInUseElsewhere(0)
		let first = try await sending.value
		let second = try await transfer.attach(job.id, attempt: 1) { _ in }

		XCTAssertEqual(first, .busyElsewhere)
		XCTAssertNil(second)
		XCTAssertEqual(sessions.sessions.count, 2)
	}

	func testOneIdentifierOpensOneSession() async throws {
		let gate = holdStorage()
		let job = try sendingJob()
		let sending = try startSending(job)
		await waitUntil("the task runs") { StubURLProtocol.records.count == 1 }

		let attached = Task { try await transfer.attach(job.id, attempt: 1) { _ in } }
		let woken = Task { await transfer.eventsDelivered(sessionIdentifier: MediaUploadSessionName(id: job.id, attempt: 1).identifier) }
		try await Task.sleep(nanoseconds: 50_000_000)
		gate.signal()
		_ = try await (sending.value, attached.value)
		await woken.value

		XCTAssertEqual(sessions.sessions.count, 1)
	}

	func testACallerThatGoesAwayLeavesTheTaskRunning() async throws {
		let gate = holdStorage()
		let job = try sendingJob()
		let sending = try startSending(job)
		await waitUntil("the task runs") { StubURLProtocol.records.count == 1 }

		sending.cancel()
		do {
			_ = try await sending.value
			XCTFail("a cancelled caller gets no answer")
		} catch {
			XCTAssertTrue(error is CancellationError)
		}
		gate.signal()

		await waitUntil("the transfer still ends in the record") { [self] in store.load(job.id)?.state == .received }
	}

	func testCancelStopsTheTask() async throws {
		_ = holdStorage()
		let job = try sendingJob()
		let sending = try startSending(job)
		await waitUntil("the task runs") { StubURLProtocol.records.count == 1 }

		transfer.cancel(job.id, attempt: 1)

		let answer = try await sending.value
		XCTAssertEqual(answer, .broken)
		XCTAssertEqual(sleeper.slept, [])
	}

	func testACancelThatFindsTheSessionBusyIsTriedAgain() async throws {
		transfer.cancel(MediaUploadId(raw: "one"), attempt: 1)
		sessions.reportInUseElsewhere(0)
		await waitUntil("it waits before the next cancel") { [self] in sleeper.slept == [30] }
		XCTAssertEqual(sessions.sessions.count, 1)

		sleeper.wake()

		await waitUntil("it opens the session again") { [self] in sessions.sessions.count == 2 }
		try await Task.sleep(nanoseconds: 100_000_000)
		XCTAssertEqual(sleeper.slept, [30], "once the session is free, one cancel is enough")
	}

	func testAWakeWithNoAnswerReturnsWhenTheEventsEnd() async {
		let identifier = MediaUploadSessionName(id: MediaUploadId(raw: "one"), attempt: 1).identifier
		let waking = Task { await transfer.eventsDelivered(sessionIdentifier: identifier) }
		await waitUntil("the session opens") { [self] in sessions.sessions.count == 1 }

		sessions.delegates[0].urlSessionDidFinishEvents(forBackgroundURLSession: sessions.sessions[0])

		await waking.value
	}

	func testAWakeReturnsWhenAnotherProcessTakesTheSession() async throws {
		let name = MediaUploadSessionName(id: MediaUploadId(raw: "one"), attempt: 1)
		transfer.cancel(name.id, attempt: name.attempt)
		let session = sessions.sessions[0]
		let task = session.dataTask(with: try XCTUnwrap(URL(string: UploadFixtures.storageAddress)))
		sessions.delegates[0].urlSession(
			session, task: task, didCompleteWithError: URLError(.backgroundSessionInUseByAnotherProcess)
		)
		try await Task.sleep(nanoseconds: 50_000_000)
		let waking = Task { await transfer.eventsDelivered(sessionIdentifier: name.identifier) }
		try await Task.sleep(nanoseconds: 50_000_000)

		sessions.reportInUseElsewhere(0)

		await waking.value
	}

	func testAWakeForEventsThatAlreadyCameReturnsAtOnce() async throws {
		_ = holdStorage()
		let job = try sendingJob()
		let sending = try startSending(job)
		await waitUntil("the task runs") { StubURLProtocol.records.count == 1 }
		sessions.delegates[0].urlSessionDidFinishEvents(forBackgroundURLSession: sessions.sessions[0])
		try await Task.sleep(nanoseconds: 50_000_000)

		await transfer.eventsDelivered(sessionIdentifier: MediaUploadSessionName(id: job.id, attempt: 1).identifier)

		transfer.cancel(job.id, attempt: 1)
		_ = try await sending.value
	}

	func testAWakeForASessionThatIsNotOursOpensNothing() async {
		await transfer.eventsDelivered(sessionIdentifier: "com.readplace.ShareExtension.upload.one")
		await transfer.eventsDelivered(sessionIdentifier: "com.readplace.ShareExtension.media.one")

		XCTAssertEqual(sessions.sessions.count, 0)
	}
}

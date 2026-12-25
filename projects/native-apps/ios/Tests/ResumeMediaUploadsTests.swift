import Combine
import XCTest
@testable import Readplace

@MainActor
final class ResumeMediaUploadsTests: XCTestCase {
	private lazy var bench = MediaUploadBench()
	private lazy var time = FakeBackgroundTime()
	private lazy var resume = bench.makeResume(backgroundTime: time)

	override func tearDown() {
		StubURLProtocol.reset()
		super.tearDown()
	}

	private func released(_ claim: MediaUploadClaim) throws -> MediaUploadId {
		try bench.store.release(claim)
		return claim.id
	}

	private func identifier(_ id: MediaUploadId) -> String {
		MediaUploadSessionName(id: id, attempt: 1).identifier
	}

	private func holdStorage() -> DispatchSemaphore {
		let gate = DispatchSemaphore(value: 0)
		bench.server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: gate))
		return gate
	}

	private func settled() async {
		try? await Task.sleep(nanoseconds: 100_000_000)
	}

	private func ids() -> [MediaUploadId] {
		resume.uploads.map(\.id)
	}

	// MARK: - In the foreground

	func testASavedFileRaisesTheCount() async throws {
		let id = try released(try bench.job())

		resume.look()

		await waitUntil("the file is saved") { [self] in resume.savedCount == 1 }
		XCTAssertNil(bench.store.load(id))
		XCTAssertEqual(resume.uploads, [])
		XCTAssertTrue(bench.unseenSave.exists)
		XCTAssertEqual(bench.looks.slept, [])
	}

	func testShowsHowMuchWasSent() async throws {
		let gate = holdStorage()
		let id = try released(try bench.job())
		resume.look()
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }

		bench.sessions.delegates[0].urlSession(
			bench.sessions.sessions[0],
			task: bench.sessions.sessions[0].dataTask(with: URL(string: UploadFixtures.storageAddress)!),
			didSendBodyData: 42, totalBytesSent: 42, totalBytesExpectedToSend: 100
		)

		await waitUntil("the row moves") { [self] in resume.uploads.first?.fraction == 0.42 }
		XCTAssertEqual(ids(), [id])
		gate.signal()
		await waitUntil("the file is saved") { [self] in resume.savedCount == 1 }
	}

	func testAJobHeldByTheCardIsLeftAlone() async throws {
		let claim = try bench.job()
		let before = bench.store.load(claim.id)

		resume.look()

		await waitUntil("the row shows") { [self] in ids() == [claim.id] }
		await waitUntil("it looks again when the claim runs out") { [self] in bench.looks.slept == [60] }
		XCTAssertEqual(bench.store.load(claim.id), before)
		XCTAssertEqual(bench.server.steps, [])
	}

	func testAJobThatNeedsAttentionWaitsForTheReader() async throws {
		let id = try released(try bench.job { $0.move(to: .needsAttention(MediaUploadFailure(reason: .empty))) })

		resume.look()

		await waitUntil("the row shows") { [self] in ids() == [id] }
		await settled()
		XCTAssertEqual(bench.looks.slept, [])
		XCTAssertEqual(bench.server.steps, [])
	}

	func testOneLookIsPendingAtATime() async throws {
		let first = try bench.job()

		resume.look()
		await waitUntil("a look is set") { [self] in bench.looks.slept.count == 1 }
		resume.look()
		await waitUntil("the next one replaces it") { [self] in bench.looks.slept.count == 2 }
		try bench.store.release(first)
		bench.looks.wake()

		await waitUntil("the file is saved") { [self] in resume.savedCount == 1 }
		await settled()
		XCTAssertEqual(bench.server.records(.confirm).count, 1)
		XCTAssertEqual(bench.looks.slept, [60, 60])
	}

	func testLooksAgainWhenAnotherProcessHadTheSession() async throws {
		_ = holdStorage()
		let id = try released(try bench.job())
		resume.look()
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }

		bench.sessions.reportInUseElsewhere(0)

		await waitUntil("it waits before the next look") { [self] in bench.looks.slept == [30] }
		XCTAssertEqual(ids(), [id])
		bench.clock += 30
		bench.looks.wake()
		await waitUntil("it follows the job again") { [self] in resume.savedCount == 1 }
	}

	func testTwoLooksAtOnceConfirmOnce() async throws {
		_ = try released(try bench.stagedJob(.received))

		resume.look()
		resume.look()

		await waitUntil("the file is saved") { [self] in resume.savedCount == 1 }
		await settled()
		XCTAssertEqual(bench.server.steps, [.confirm])
	}

	func testOneFailureDoesNotStopTheNextJob() async throws {
		let empty = try released(try bench.job(bytes: 0))
		bench.clock += 1
		_ = try released(try bench.job())

		resume.look()

		await waitUntil("the second file is saved") { [self] in resume.savedCount == 1 }
		await waitUntil("the first needs attention") { [self] in resume.uploads.first?.job.failure?.reason == .empty }
		XCTAssertEqual(ids(), [empty])
	}

	func testALongTransferDoesNotHoldUpAnotherJob() async throws {
		let gate = holdStorage()
		let long = try released(try bench.job())
		bench.clock += 1
		_ = try released(try bench.stagedJob(.received))

		resume.look()

		await waitUntil("the second file is saved") { [self] in resume.savedCount == 1 }
		await waitUntil("the first is still sending") { [self] in resume.uploads.map(\.job.state) == [.sending] }
		XCTAssertEqual(ids(), [long])
		gate.signal()
		await waitUntil("both are saved") { [self] in resume.savedCount == 2 }
	}

	func testAPassingFailureIsTriedAgainWhenItsTimeComes() async throws {
		bench.server.answer(
			.discover, ScriptedUploadServer.throttled, .json(200, UploadFixtures.collection())
		)
		_ = try released(try bench.job())
		resume.look()
		await waitUntil("it waits for the next try") { [self] in bench.looks.slept == [30] }

		resume.look()
		await waitUntil("an early look leaves the job alone") { [self] in bench.looks.slept.count == 2 }
		XCTAssertEqual(bench.server.steps, [.discover])

		bench.clock += 30
		bench.looks.wake()
		await waitUntil("the file is saved") { [self] in resume.savedCount == 1 }
	}

	func testAJobFromAnotherSignInIsDeletedAndNeverPublished() async throws {
		let copied = try released(try bench.job(epoch: "another"))
		let held = try bench.job(epoch: "another")
		var published: [[MediaUpload]] = []
		let watching = resume.$uploads.sink { published.append($0) }

		resume.look()

		await waitUntil("the job is deleted") { [self] in bench.store.load(copied) == nil }
		await waitUntil("it looks again for the held one") { [self] in bench.looks.slept == [60] }
		XCTAssertNotNil(bench.store.load(held.id))
		XCTAssertEqual(published.filter { !$0.isEmpty }, [])
		XCTAssertEqual(bench.server.steps, [])
		watching.cancel()
	}

	func testATransferFromAnotherSignInIsStopped() async throws {
		let claim = try bench.job(epoch: "another") { $0.attempt = 1; $0.move(to: .sending) }
		_ = try released(claim)

		resume.look()

		await waitUntil("the job is deleted") { [self] in bench.store.load(claim.id) == nil }
		XCTAssertEqual(bench.sessions.sessions.count, 1)
		XCTAssertEqual(bench.server.steps, [])
	}

	func testSignedOutTheAppLeavesEveryJobAlone() async throws {
		bench.tokens.clear()
		let id = try released(try bench.job())

		resume.look()
		await settled()

		XCTAssertNotNil(bench.store.load(id))
		XCTAssertEqual(resume.uploads, [])
	}

	func testALookBegunBeforeASignOutTouchesNothing() async throws {
		let id = try released(try bench.job())
		let anothers = try released(try bench.job(epoch: "another"))

		resume.look()
		resume.stop([])
		await settled()

		XCTAssertEqual(resume.uploads, [])
		XCTAssertNotNil(bench.store.load(id))
		XCTAssertNotNil(bench.store.load(anothers))
		XCTAssertEqual(bench.server.steps, [])
	}

	func testStoppingEmptiesTheUploads() async throws {
		_ = holdStorage()
		let id = try released(try bench.job())
		resume.look()
		await waitUntil("the send starts") { [self] in resume.uploads.first?.job.state == .sending }
		let sending = try XCTUnwrap(bench.store.load(id))

		resume.stop([sending])
		bench.store.purgeAll()

		XCTAssertEqual(resume.uploads, [])
		await settled()
		XCTAssertEqual(resume.uploads, [])
		XCTAssertEqual(resume.savedCount, 0)
		XCTAssertEqual(bench.server.records(.confirm).count, 0)
	}

	// MARK: - What the reader taps

	func testCancelStopsTheTransferAndRemovesTheRow() async throws {
		_ = holdStorage()
		let id = try released(try bench.job())
		resume.look()
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }

		resume.discard(id)

		XCTAssertEqual(resume.uploads, [])
		XCTAssertNil(bench.store.load(id))
		await settled()
		XCTAssertEqual(resume.uploads, [])
		XCTAssertEqual(bench.server.records(.confirm).count, 0)
	}

	func testCancelDoesNothingOnceAConfirmWasSent() async throws {
		_ = holdStorage()
		let claim = try bench.stagedJob(.received)
		resume.look()
		await waitUntil("the row shows") { [self] in ids() == [claim.id] }

		resume.discard(claim.id)

		XCTAssertEqual(ids(), [claim.id])
	}

	func testTryAgainAfterAQuotaRefusalSavesTheFile() async throws {
		let quota = MediaUploadFailure(reason: .refused, detail: "Try again tomorrow.", canRetry: true)
		let id = try released(try bench.stagedJob(.needsAttention(quota)))
		resume.look()
		await waitUntil("the row shows") { [self] in ids() == [id] }

		resume.tryAgain(id)

		await waitUntil("the file is saved") { [self] in resume.savedCount == 1 }
		XCTAssertEqual(resume.uploads, [])
		XCTAssertEqual(bench.server.steps, [.confirm])
	}

	func testTryAgainOnAJobSomeoneElseHoldsDoesNothing() async throws {
		let claim = try bench.stagedJob(.received)

		resume.tryAgain(claim.id)
		await settled()

		XCTAssertEqual(bench.server.steps, [])
		XCTAssertEqual(bench.store.load(claim.id)?.heldBy, claim.heldBy)
	}

	func testDismissRemovesTheRow() async throws {
		let id = try released(try bench.job { $0.move(to: .needsAttention(MediaUploadFailure(reason: .empty))) })
		resume.look()
		await waitUntil("the row shows") { [self] in ids() == [id] }

		resume.discard(id)

		XCTAssertEqual(resume.uploads, [])
		XCTAssertNil(bench.store.load(id))
	}

	// MARK: - On a wake

	private func wake(_ identifier: String, whenDrained: @escaping () -> Void = {}) {
		resume.resume(sessionIdentifier: identifier, whenDrained: whenDrained)
	}

	private func deliverEvents() async {
		await waitUntil("the session opens") { [self] in !bench.sessions.sessions.isEmpty }
		bench.sessions.delegates[0].urlSessionDidFinishEvents(forBackgroundURLSession: bench.sessions.sessions[0])
	}

	func testBackgroundTimeBeginsBeforeTheSystemHandlerRuns() async throws {
		let id = try released(try bench.stagedJob(.received))
		var eventsAtHandler: [String]?

		wake(identifier(id)) { [self] in eventsAtHandler = time.events }
		await deliverEvents()

		await waitUntil("the handler runs") { eventsAtHandler != nil }
		XCTAssertEqual(eventsAtHandler, ["begin"])
		await waitUntil("the time is handed back") { [self] in time.events == ["begin", "end"] }
	}

	func testAWakeConfirmsWhatStorageHas() async throws {
		let id = try released(try bench.stagedJob(.received))

		wake(identifier(id))
		await deliverEvents()

		await waitUntil("the time is handed back") { [self] in time.events == ["begin", "end"] }
		XCTAssertNil(bench.store.load(id))
		XCTAssertEqual(resume.savedCount, 1)
		XCTAssertEqual(bench.server.steps, [.confirm])
	}

	func testAWakeWaitsForARunOfItsOwn() async throws {
		let storage = holdStorage()
		let confirm = DispatchSemaphore(value: 0)
		bench.server.answer(.confirm, ScriptedUploadServer.saved.held(until: confirm))
		let id = try released(try bench.job())
		resume.look()
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }

		wake(identifier(id))
		storage.signal()
		await waitUntil("the confirm is sent") { [self] in bench.server.steps.last == .confirm }
		await waitUntil("background time begins") { [self] in time.events == ["begin"] }
		confirm.signal()

		await waitUntil("the time is handed back") { [self] in time.events == ["begin", "end"] }
		XCTAssertEqual(resume.savedCount, 1)
		XCTAssertEqual(bench.server.records(.confirm).count, 1)
	}

	func testAWakeWritesTheResultOfAHeldJobAndConfirmsNothing() async throws {
		let claim = try bench.stagedJob(.sending)
		wake(identifier(claim.id))
		await waitUntil("the session opens") { [self] in bench.sessions.sessions.count == 1 }

		var upload = URLRequest(url: try XCTUnwrap(URL(string: UploadFixtures.storageAddress)))
		upload.httpMethod = "POST"
		bench.sessions.sessions[0].dataTask(with: upload).resume()

		await waitUntil("the time is handed back") { [self] in time.events == ["begin", "end"] }
		XCTAssertEqual(bench.store.load(claim.id)?.state, .received)
		XCTAssertEqual(bench.store.load(claim.id)?.heldBy, claim.heldBy)
		XCTAssertEqual(bench.server.records(.confirm).count, 0)
	}

	func testAWakeNeverStagesOrSends() async throws {
		bench.server.answer(
			.confirm, .json(409, UploadFixtures.refusal(code: "upload_not_received", message: "No file."))
		)
		let id = try released(try bench.stagedJob(.sending))

		wake(identifier(id))
		await deliverEvents()

		await waitUntil("the time is handed back") { [self] in time.events == ["begin", "end"] }
		XCTAssertEqual(bench.store.load(id)?.state, .copied)
		XCTAssertEqual(bench.server.steps, [.confirm])
	}

	func testALookDuringAWakesRunIsRepeatedWhenTheRunEnds() async throws {
		let confirm = DispatchSemaphore(value: 0)
		let notReceived = StubURLProtocol.Stub.json(409, UploadFixtures.refusal(code: "upload_not_received", message: "No file."))
		bench.server.answer(.confirm, notReceived.held(until: confirm), ScriptedUploadServer.saved)
		let id = try released(try bench.stagedJob(.received))
		wake(identifier(id))
		await deliverEvents()
		await waitUntil("the confirm is sent") { [self] in bench.server.steps.last == .confirm }

		resume.look()
		await settled()
		confirm.signal()

		await waitUntil("the file is saved") { [self] in resume.savedCount == 1 }
		XCTAssertNil(bench.store.load(id))
	}

	func testAWakeWithNoRecordOnlyCallsTheHandler() async {
		var drained = 0

		wake(identifier(MediaUploadId(raw: "gone"))) { drained += 1 }
		await deliverEvents()

		await waitUntil("the time is handed back") { [self] in time.events == ["begin", "end"] }
		XCTAssertEqual(drained, 1)
		XCTAssertEqual(bench.server.steps, [])
	}

	func testAWakeForASessionItCannotNameStillCallsTheHandler() async {
		var drained = 0

		wake("com.readplace.ShareExtension.media.broken") { drained += 1 }

		await waitUntil("the time is handed back") { [self] in time.events == ["begin", "end"] }
		XCTAssertEqual(drained, 1)
	}
}

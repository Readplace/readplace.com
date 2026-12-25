import XCTest
@testable import Readplace

@MainActor
final class MediaUploadStepsTests: XCTestCase {
	private lazy var bench = MediaUploadBench()
	private var server: ScriptedUploadServer { bench.server }
	private let whole: [ScriptedUploadServer.Step] = [.discover, .entry, .stage, .storage, .confirm]

	override func tearDown() {
		StubURLProtocol.reset()
		super.tearDown()
	}

	private func assertSaved(_ claim: MediaUploadClaim, _ ending: MediaUploadEnding, line: UInt = #line) {
		XCTAssertEqual(ending, .saved, line: line)
		XCTAssertNil(bench.store.load(claim.id), line: line)
		XCTAssertEqual(bench.fileNames(of: claim), [], line: line)
		XCTAssertTrue(bench.unseenSave.exists, line: line)
	}

	private func assertFailed(
		_ claim: MediaUploadClaim, _ ending: MediaUploadEnding, _ failure: MediaUploadFailure, line: UInt = #line
	) throws {
		let job = try XCTUnwrap(bench.store.load(claim.id), line: line)
		XCTAssertEqual(job.failure, failure, line: line)
		XCTAssertEqual(ending, .needsAttention(try unheld(job)), line: line)
		XCTAssertEqual(bench.fileNames(of: claim), ["json"], line: line)
	}

	private func unheld(_ job: MediaUploadJob) throws -> MediaUploadJob {
		var held = job
		held.hold(by: lastHolder, at: bench.clock)
		return held
	}

	private var lastHolder = ""

	private func run(_ claim: MediaUploadClaim, maySend: Bool = true) async -> MediaUploadEnding {
		lastHolder = claim.heldBy
		return await bench.run(claim, maySend: maySend)
	}

	private func assertWaits(
		_ claim: MediaUploadClaim, _ ending: MediaUploadEnding, uploaded: Bool, tries: Int = 1, after seconds: TimeInterval = 30,
		line: UInt = #line
	) throws {
		XCTAssertEqual(ending, .waiting(uploaded: uploaded), line: line)
		let job = try XCTUnwrap(bench.store.load(claim.id), line: line)
		XCTAssertEqual(job.tries, tries, line: line)
		XCTAssertEqual(job.nextTryAt, bench.clock.addingTimeInterval(seconds), line: line)
		XCTAssertNil(job.heldUntil, line: line)
	}

	func testACopiedFileIsCheckedStagedSentAndConfirmed() async throws {
		let claim = try bench.job("Middlemarch.epub", bytes: 64)
		var states: [MediaUploadState] = []
		var written = Data()
		bench.writeBody = { form, url in
			try form.write(to: url)
			written = try Data(contentsOf: url)
		}

		let ending = await bench.steps.run(claim, maySend: true) { job, _ in
			if states.last != job.state { states.append(job.state) }
		}

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, whole)
		XCTAssertEqual(states, [.copied, .sending, .received])
		let stage = try XCTUnwrap(server.records(.stage).first)
		XCTAssertEqual(TestSupport.formFields(stage.body), ["fileName": "Middlemarch.epub", "byteLength": "64"])
		let upload = try XCTUnwrap(server.records(.storage).first)
		let parts = TestSupport.multipartParts(
			contentType: upload.request.value(forHTTPHeaderField: "Content-Type"), body: written
		)
		XCTAssertEqual(parts.map(\.name), ["success_action_status", "key", "Policy", "file"])
		XCTAssertEqual(parts.last?.body, Data("source".utf8))
	}

	func testReportsHowMuchWasSent() async throws {
		let gate = DispatchSemaphore(value: 0)
		server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: gate))
		let claim = try bench.job()
		var fractions: [Double] = []

		let running = Task { await bench.steps.run(claim, maySend: true) { _, sent in fractions += [sent].compactMap { $0 } } }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }
		bench.sessions.delegates[0].urlSession(
			bench.sessions.sessions[0],
			task: bench.sessions.sessions[0].dataTask(with: URL(string: UploadFixtures.storageAddress)!),
			didSendBodyData: 42, totalBytesSent: 42, totalBytesExpectedToSend: 100
		)
		await waitUntil("the fraction arrives") { fractions.contains(0.42) }
		gate.signal()

		assertSaved(claim, await running.value)
	}

	// MARK: - Which jobs the app picks up

	func testAJobThatNeedsAttentionIsLeftForTheReader() async throws {
		let failure = MediaUploadFailure(reason: .empty)
		let claim = try bench.job { $0.move(to: .needsAttention(failure)) }

		let ending = await run(claim)

		try assertFailed(claim, ending, failure)
		XCTAssertEqual(server.steps, [])
	}

	func testACopyThatNeverFinishedAsksForTheFileAgain() async throws {
		let claim = try bench.job { _ in }

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .shareAgain))
		XCTAssertEqual(server.steps, [])
	}

	func testASendingJobWithARunningTaskIsFollowed() async throws {
		let gate = DispatchSemaphore(value: 0)
		server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: gate))
		let first = try bench.job()
		let closing = Task { await bench.run(first) }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }
		closing.cancel()
		let closed = await closing.value
		XCTAssertEqual(closed, .stopped)
		XCTAssertEqual(bench.store.load(first.id)?.state, .sending, "closing the card is not a failure")

		let second = try bench.claimAgain(first)
		let following = Task { await bench.run(second) }
		gate.signal()

		assertSaved(second, await following.value)
		XCTAssertEqual(server.steps, whole, "one send only")
	}

	func testASendingJobAnotherProcessHasIsLeftAlone() async throws {
		server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: DispatchSemaphore(value: 0)))
		let claim = try bench.job()
		let running = Task { await bench.run(claim) }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }
		let before = try XCTUnwrap(bench.store.load(claim.id))

		bench.sessions.reportInUseElsewhere(0)

		let ending = await running.value
		XCTAssertEqual(ending, .busyElsewhere)
		let after = try XCTUnwrap(bench.store.load(claim.id))
		XCTAssertEqual(after.state, .sending)
		XCTAssertEqual(after.attempt, before.attempt)
		XCTAssertNil(after.heldBy)
	}

	func testASendingJobWithNoTaskIsConfirmedFirst() async throws {
		let claim = try bench.stagedJob(.sending)

		let ending = await run(claim)

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, [.confirm])
	}

	func testAReceivedJobIsConfirmed() async throws {
		let claim = try bench.stagedJob(.received)

		let ending = await run(claim, maySend: false)

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, [.confirm])
		XCTAssertEqual(server.records(.confirm).first?.body, Data())
	}

	func testAReceivedJobWithNoConfirmAddressAsksForTheFileAgain() async throws {
		let claim = try bench.job { $0.move(to: .received) }

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .shareAgain))
	}

	func testAJobThatIsGoneStops() async throws {
		let claim = try bench.job()
		XCTAssertTrue(bench.store.discard(claim.id))

		let ending = await run(claim)

		XCTAssertEqual(ending, .stopped)
	}

	// MARK: - What storage answers

	func testARefusedFormStartsAgainOnce() async throws {
		server.answer(.storage, StubURLProtocol.Stub(status: 403), StubURLProtocol.Stub(status: 201))
		let claim = try bench.job()

		let ending = await run(claim)

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, [.discover, .entry, .stage, .storage, .discover, .entry, .stage, .storage, .confirm])
		XCTAssertEqual(
			bench.sessions.configurations.map(\.identifier),
			["com.readplace.ShareExtension.media.\(claim.id.raw).1", "com.readplace.ShareExtension.media.\(claim.id.raw).2"]
		)
	}

	func testASecondRefusedFormAsksForTheFileAgain() async throws {
		server.answer(.storage, StubURLProtocol.Stub(status: 403))
		let claim = try bench.job()

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .shareAgain))
		XCTAssertEqual(server.records(.storage).count, 2)
		XCTAssertEqual(server.records(.confirm).count, 0)
	}

	func testAStorageFailureIsConfirmedAtOnce() async throws {
		server.answer(.storage, StubURLProtocol.Stub(status: 503))
		let claim = try bench.job()

		let ending = await run(claim)

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, whole)
	}

	func testABrokenTransferIsConfirmedAtOnce() async throws {
		server.fail(.storage, .networkConnectionLost)
		let claim = try bench.job()

		let ending = await run(claim)

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, whole)
	}

	func testARefusedFormIsStagedAgainAfterAThrottledStage() async throws {
		server.answer(.storage, StubURLProtocol.Stub(status: 403), StubURLProtocol.Stub(status: 201))
		server.answer(
			.stage, .json(201, UploadFixtures.staged()), ScriptedUploadServer.throttled, .json(201, UploadFixtures.staged())
		)
		let first = try bench.job()

		let waiting = await run(first)

		try assertWaits(first, waiting, uploaded: false)
		XCTAssertEqual(bench.store.load(first.id)?.state, .copied)
		XCTAssertEqual(bench.store.load(first.id)?.storageRefusals, 1)

		let second = try bench.claimAgain(first)
		let ending = await run(second)
		assertSaved(second, ending)
	}

	// MARK: - What a confirm answers

	func testAMissingFileIsSentAgainWithTheSameForm() async throws {
		server.answer(.confirm, .json(409, UploadFixtures.refusal(code: "upload_not_received", message: "No file.")), ScriptedUploadServer.saved)
		let claim = try bench.stagedJob(.sending)

		let ending = await run(claim)

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, [.confirm, .storage, .confirm])
	}

	func testAMissingFileIsStagedAgainOnceItsFormIsAnHourOld() async throws {
		server.answer(.confirm, .json(409, UploadFixtures.refusal(code: "upload_not_received", message: "No file.")), ScriptedUploadServer.saved)
		let claim = try bench.stagedJob(.sending)
		bench.clock += 3600

		let ending = await run(claim)

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, [.confirm] + whole)
	}

	func testAFourthSendNeverStarts() async throws {
		server.answer(.confirm, .json(409, UploadFixtures.refusal(code: "upload_not_received", message: "No file.")))
		let sending = try bench.stagedJob(.sending) { $0.attempt = 3 }

		let ending = await run(sending)

		try assertFailed(sending, ending, MediaUploadFailure(reason: .shareAgain))
		XCTAssertEqual(server.steps, [.confirm])

		let copied = try bench.job { $0.attempt = 3; $0.move(to: .copied) }
		let second = await run(copied)

		try assertFailed(copied, second, MediaUploadFailure(reason: .shareAgain))
		XCTAssertEqual(server.steps, [.confirm], "it does not stage either")
	}

	func testAnExpiredUploadStartsAgain() async throws {
		server.answer(
			.confirm, .json(404, UploadFixtures.refusal(code: "upload_session_not_found", message: "Gone.")), ScriptedUploadServer.saved
		)
		let claim = try bench.stagedJob(.received)

		let ending = await run(claim)

		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, [.confirm] + whole)
	}

	func testAnItemSavedWithoutItsTextIsStillSaved() async throws {
		server.answer(.confirm, .json(422, UploadFixtures.refusal(code: "upload_failed", message: "Not read.")))
		let claim = try bench.stagedJob(.received)

		let ending = await run(claim)

		assertSaved(claim, ending)
	}

	func testAUsedAllowanceCanBeTriedAgain() async throws {
		for code in ["book-quota", "transcript-quota"] {
			server.answer(.confirm, .json(422, UploadFixtures.refusal(code: code, message: "Try again tomorrow.")))
			let claim = try bench.stagedJob(.received)

			let ending = await run(claim)

			try assertFailed(
				claim, ending, MediaUploadFailure(reason: .refused, detail: "Try again tomorrow.", canRetry: true)
			)
			XCTAssertNil(bench.store.load(claim.id)?.confirmSentAt)
		}
	}

	func testALockedAccountCanBeTriedAgain() async throws {
		server.answer(.confirm, .json(403, Fixtures.messageRefusal([(type: "warning", mediaType: "text/html", body: "Verify your email.")])))
		let claim = try bench.stagedJob(.received)

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .refused, detail: "Verify your email.", canRetry: true))
	}

	func testAnyOtherRefusalShowsTheServersWords() async throws {
		server.answer(.confirm, .json(422, UploadFixtures.refusal(code: "unreadable-audio", message: "Could not be read.")))
		let claim = try bench.stagedJob(.received)

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .refused, detail: "Could not be read."))
	}

	func testAConfirmAnswerThatCannotBeReadMayAlreadyBeSaved() async throws {
		server.answer(.confirm, .json(200, "{}"))
		let claim = try bench.stagedJob(.received)

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .mayAlreadyBeSaved))
	}

	func testAConfirmThatIsStillAwaitedIsTriedLater() async throws {
		server.answer(.confirm, .json(200, UploadFixtures.awaitingConfirm))
		let claim = try bench.stagedJob(.received)

		let ending = await run(claim)

		try assertWaits(claim, ending, uploaded: true)
	}

	func testAConfirmThatNeverLeftThePhoneCanStillBeCancelled() async throws {
		for (code, tries) in [(URLError.Code.notConnectedToInternet, 0), (.cannotFindHost, 1), (.cannotConnectToHost, 1)] {
			server.fail(.confirm, code)
			let claim = try bench.stagedJob(.sending)

			let ending = await run(claim)

			try assertWaits(claim, ending, uploaded: false, tries: tries)
			XCTAssertNil(bench.store.load(claim.id)?.confirmSentAt)
			XCTAssertTrue(bench.steps.discard(claim.id))
		}
	}

	func testTheSessionEndingAtConfirmAsksForASignIn() async throws {
		server.answer(.confirm, .json(401, "{}"))
		server.answer(.refresh, StubURLProtocol.Stub(status: 400, headers: ["Content-Type": "application/json"], body: Data(#"{"error":"invalid_grant"}"#.utf8)))
		let claim = try bench.stagedJob(.received)

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .signInAgain))
	}

	// MARK: - A lost confirm

	private func lostConfirm() async throws -> MediaUploadClaim {
		let claim = try bench.stagedJob(.received)
		let ending = await run(claim)
		XCTAssertEqual(ending, .waiting(uploaded: true))
		XCTAssertEqual(bench.store.load(claim.id)?.confirmSentAt, bench.clock)
		XCTAssertNil(bench.store.claim(claim.id, now: bench.clock.addingTimeInterval(59)))
		bench.clock += 60
		return try bench.claimAgain(claim)
	}

	func testALostConfirmIsAskedAboutByTheNextOwner() async throws {
		let losses: [() -> Void] = [
			{ self.server.fail(.confirm, .networkConnectionLost) },
			{ self.server.answer(.confirm, .json(503, "{}")) },
		]
		for lose in losses {
			lose()
			server.answer(.ask, ScriptedUploadServer.saved)
			let wasSaved = try await lostConfirm()
			let firstEnding = await run(wasSaved)
			assertSaved(wasSaved, firstEnding)

			lose()
			server.answer(.ask, .json(200, UploadFixtures.awaitingConfirm))
			let wasNot = try await lostConfirm()
			server.answer(.confirm, ScriptedUploadServer.saved)
			let secondEnding = await run(wasNot)
			assertSaved(wasNot, secondEnding)
		}
		XCTAssertEqual(server.steps, [.confirm, .ask, .confirm, .ask, .confirm, .confirm, .ask, .confirm, .ask, .confirm])
	}

	func testALostConfirmWhoseUploadExpiredMayAlreadyBeSaved() async throws {
		server.fail(.confirm, .timedOut)
		server.answer(.ask, .json(404, UploadFixtures.refusal(code: "upload_session_not_found", message: "Gone.")))
		let claim = try await lostConfirm()

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .mayAlreadyBeSaved))
	}

	func testALostConfirmThatSavedWithoutItsTextIsSaved() async throws {
		server.fail(.confirm, .timedOut)
		server.answer(.ask, .json(422, UploadFixtures.refusal(code: "upload_failed", message: "Not read.")))
		let claim = try await lostConfirm()

		let ending = await run(claim)

		assertSaved(claim, ending)
	}

	func testALostConfirmWithAnAnswerThatCannotBeReadMayAlreadyBeSaved() async throws {
		server.fail(.confirm, .timedOut)
		server.answer(.ask, .json(200, "{}"))
		let claim = try await lostConfirm()

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .mayAlreadyBeSaved))
	}

	func testALostConfirmWithNoAddressToAskMayAlreadyBeSaved() async throws {
		let claim = try bench.stagedJob(.received) { $0.selfHref = nil; $0.confirmSentAt = self.bench.clock }

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .mayAlreadyBeSaved))
	}

	func testALostConfirmNeverGivesUpByCount() async throws {
		server.fail(.ask, .timedOut)
		var claim = try bench.stagedJob(.received) { $0.confirmSentAt = self.bench.clock; $0.tries = 7 }

		for tries in 8...10 {
			let ending = await run(claim)
			XCTAssertEqual(ending, .waiting(uploaded: true))
			XCTAssertEqual(bench.store.load(claim.id)?.tries, tries)
			XCTAssertEqual(bench.store.load(claim.id)?.nextTryAt, bench.clock.addingTimeInterval(300))
			bench.clock += 300
			claim = try bench.claimAgain(claim)
		}
	}

	// MARK: - Checking the file

	func testRefusesBeforeStaging() async throws {
		let everyKind = "Book: EPUB, DRM-free, up to 200 MB.\nAudio: MP3 or M4A, up to 256 MB.\nVideo: MP4, up to 2 GB."
		let refused: [(name: String, bytes: Int, failure: MediaUploadFailure)] = [
			("clip.mov", 64, MediaUploadFailure(reason: .unsupportedType, detail: everyKind)),
			("Middlemarch", 64, MediaUploadFailure(reason: .unsupportedType, detail: everyKind)),
			("Middlemarch.epub", 0, MediaUploadFailure(reason: .empty)),
			("Middlemarch.epub", 300_000_000, MediaUploadFailure(reason: .tooLarge, detail: "200 MB")),
		]
		for (name, bytes, failure) in refused {
			let claim = try bench.job(name, bytes: bytes)

			let ending = await run(claim)

			try assertFailed(claim, ending, failure)
		}
		XCTAssertEqual(server.records(.stage).count, 0)
	}

	func testAnUpperCaseExtensionIsAccepted() async throws {
		let claim = try bench.job("BOOK.EPUB")

		let ending = await run(claim)

		assertSaved(claim, ending)
	}

	func testTheAllowanceComparesWholeSeconds() async throws {
		bench.length = 1_250.4
		let short = try bench.job("talk.m4a")
		let sent = await run(short)
		assertSaved(short, sent)

		bench.length = 1_250.6
		let long = try bench.job("talk.m4a")
		let refused = await run(long)
		try assertFailed(long, refused, MediaUploadFailure(reason: .tooLong, detail: "20 minutes left today"))
	}

	func testALengthThatCannotBeReadIsLeftToTheServer() async throws {
		bench.length = nil
		let unread = try bench.job("clip.mp4")
		let first = await run(unread)
		assertSaved(unread, first)

		bench.length = 90_000
		server.answer(.entry, .json(200, UploadFixtures.entry(allowance: "")))
		let unmetered = try bench.job("clip.mp4")
		let second = await run(unmetered)
		assertSaved(unmetered, second)
	}

	func testAnAccountWithNoUploadLinkSaysSo() async throws {
		server.answer(.discover, .json(200, UploadFixtures.collection(offersUploads: false)))
		let claim = try bench.job()

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .noUploadLink))
	}

	func testTheUploadAddressNeverComesFromAStoredCopy() async throws {
		let claim = try bench.job()

		_ = await run(claim)

		XCTAssertEqual(server.records(.discover).first?.request.cachePolicy, .reloadIgnoringLocalCacheData)
		XCTAssertEqual(server.records(.entry).first?.request.cachePolicy, .reloadIgnoringLocalCacheData)
	}

	// MARK: - Passing failures

	func testAThrottledRequestKeepsTheJob() async throws {
		for step in [ScriptedUploadServer.Step.discover, .entry, .stage] {
			let bench = MediaUploadBench()
			bench.server.answer(step, ScriptedUploadServer.throttled)
			let claim = try bench.job()

			let ending = await bench.run(claim)

			XCTAssertEqual(ending, .waiting(uploaded: false), step.rawValue)
			XCTAssertEqual(bench.store.load(claim.id)?.state, .copied, step.rawValue)
			XCTAssertEqual(bench.store.load(claim.id)?.nextTryAt, bench.clock.addingTimeInterval(30), step.rawValue)
			XCTAssertEqual(bench.fileNames(of: claim), ["json", "source.epub"], step.rawValue)
		}
		for step in [ScriptedUploadServer.Step.confirm, .ask] {
			let bench = MediaUploadBench()
			bench.server.answer(step, ScriptedUploadServer.throttled)
			let claim = try bench.stagedJob(.received) { $0.confirmSentAt = step == .ask ? bench.clock : nil }

			let ending = await bench.run(claim)

			XCTAssertEqual(ending, .waiting(uploaded: true), step.rawValue)
			XCTAssertEqual(bench.store.load(claim.id)?.state, .received, step.rawValue)
			XCTAssertEqual(bench.store.load(claim.id)?.nextTryAt, bench.clock.addingTimeInterval(30), step.rawValue)
			XCTAssertEqual(bench.fileNames(of: claim), ["\(claim.heldBy).multipart", "json", "source.epub"], step.rawValue)
		}
	}

	func testAServerFailureBeforeStagingKeepsTheJob() async throws {
		for step in [ScriptedUploadServer.Step.discover, .entry, .stage] {
			let bench = MediaUploadBench()
			bench.server.answer(step, .json(503, "{}"))
			let claim = try bench.job()

			let ending = await bench.run(claim)

			XCTAssertEqual(ending, .waiting(uploaded: false), step.rawValue)
			XCTAssertEqual(bench.store.load(claim.id)?.tries, 1, step.rawValue)
		}
	}

	func testANetworkFailureBeforeStagingKeepsTheJob() async throws {
		server.fail(.discover, .timedOut)
		let claim = try bench.job()

		let ending = await run(claim)

		try assertWaits(claim, ending, uploaded: false)
		XCTAssertEqual(bench.store.load(claim.id)?.state, .copied)
	}

	func testAnAnswerThatIsNotReadplacesIsAPassingFailure() async throws {
		server.answer(.entry, StubURLProtocol.Stub(status: 200, headers: ["Content-Type": "text/html"], body: Data("<p>Sign in to Wi-Fi</p>".utf8)))
		let claim = try bench.job()

		let ending = await run(claim)

		try assertWaits(claim, ending, uploaded: false)
	}

	func testAFailedRefreshKeepsTheJob() async throws {
		server.answer(.discover, .json(401, "{}"))
		server.answer(.refresh, .json(503, "{}"))
		let claim = try bench.job()

		let ending = await run(claim)

		try assertWaits(claim, ending, uploaded: false)
	}

	func testASignInRefreshedByTheOtherProcessKeepsTheJob() async throws {
		let tokens = bench.tokens
		server.answer(.discover, .json(401, "{}"))
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/oauth/token" {
				_ = try tokens.authRecords.update { $0.accountEpoch = "another" }
				return .json(200, Fixtures.tokenResponse(access: "access-2", refresh: "refresh-2"))
			}
			return .json(401, "{}")
		}
		let claim = try bench.job()

		let ending = await run(claim)

		try assertWaits(claim, ending, uploaded: false)
	}

	func testTheEighthPassingFailureGivesUp() async throws {
		server.answer(.discover, ScriptedUploadServer.throttled)
		var claim = try bench.job()

		for (index, seconds) in [30.0, 60, 120, 240, 300, 300, 300].enumerated() {
			let ending = await run(claim)
			try assertWaits(claim, ending, uploaded: false, tries: index + 1, after: seconds)
			claim = try bench.claimAgain(claim)
		}
		let last = await run(claim)

		try assertFailed(claim, last, MediaUploadFailure(reason: .shareAgain))
	}

	func testBeingOfflineIsNotCounted() async throws {
		server.fail(.discover, .notConnectedToInternet)
		var claim = try bench.job { $0.move(to: .copied); $0.tries = 7 }

		for _ in 1...3 {
			let ending = await run(claim)
			try assertWaits(claim, ending, uploaded: false, tries: 7)
			claim = try bench.claimAgain(claim)
		}
	}

	func testARefusedDiscoveryShowsTheServersWords() async throws {
		server.answer(.discover, .json(403, Fixtures.messageRefusal([(type: "warning", mediaType: "text/html", body: "Verify your email.")])))
		let worded = try bench.job()
		let first = await run(worded)
		try assertFailed(worded, first, MediaUploadFailure(reason: .refused, detail: "Verify your email."))

		server.answer(.discover, .json(404, Fixtures.sirenError(code: "not-found", message: "Not here.")))
		let coded = try bench.job()
		let second = await run(coded)
		try assertFailed(coded, second, MediaUploadFailure(reason: .refused, detail: "Not here."))
	}

	func testARefusedStageShowsTheServersWords() async throws {
		server.answer(.stage, .json(413, UploadFixtures.refusal(code: "upload_too_large", message: "Too large.")))
		let claim = try bench.job()

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .refused, detail: "Too large."))
	}

	func testAnEntryThatCannotBeReadIsRefused() async throws {
		server.answer(.entry, .json(200, "{}"))
		let claim = try bench.job()

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .refused))
	}

	// MARK: - The sign-in

	func testAnotherSignInsJobSendsNothing() async throws {
		let jobs = [try bench.job(epoch: "another"), try bench.job(epoch: "another") { $0.move(to: .received); $0.confirm = UploadConfirm(href: UploadFixtures.confirmPath, method: "POST") }]

		for claim in jobs {
			let ending = await run(claim)

			XCTAssertEqual(ending, .stopped)
			XCTAssertNil(bench.store.load(claim.id))
			XCTAssertEqual(bench.fileNames(of: claim), [])
		}
		XCTAssertEqual(server.steps, [])
	}

	func testSigningOutDuringAnUploadAsksForASignIn() async throws {
		let claim = try bench.job()
		bench.tokens.clear()

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .signInAgain))
		XCTAssertEqual(server.steps, [])
	}

	// MARK: - The body

	func testNoSpaceLeavesNoFileAndStartsNoTransfer() async throws {
		bench.writeBody = { _, url in
			try Data("half".utf8).write(to: url)
			throw CocoaError(.fileWriteOutOfSpace)
		}
		let claim = try bench.job()

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .noSpace))
		XCTAssertEqual(server.steps, [.discover, .entry, .stage])
	}

	func testASourceThatCannotBeReadSaysSo() async throws {
		let claim = try bench.job()
		let job = try XCTUnwrap(bench.store.load(claim.id))
		try FileManager.default.removeItem(at: bench.store.sourceURL(of: job.id, fileName: job.fileName))

		let ending = await run(claim)

		try assertFailed(claim, ending, MediaUploadFailure(reason: .fileUnreadable))
	}

	func testStagingAgainReplacesTheEarlierBody() async throws {
		server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: DispatchSemaphore(value: 0)))
		let first = try bench.stagedJob(.copied)
		try bench.store.release(first)
		let second = try bench.claimAgain(first)

		let running = Task { await bench.run(second) }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }

		XCTAssertEqual(bench.fileNames(of: second), ["\(second.heldBy).multipart", "json", "source.epub"])
		running.cancel()
		_ = await running.value
	}

	func testAJobThatMayNotSendGoesBackToCopied() async throws {
		let copied = try bench.job()
		let first = await run(copied, maySend: false)
		XCTAssertEqual(first, .waiting(uploaded: false))
		XCTAssertEqual(server.steps, [])

		server.answer(.confirm, .json(409, UploadFixtures.refusal(code: "upload_not_received", message: "No file.")))
		let sending = try bench.stagedJob(.sending)
		let second = await run(sending, maySend: false)
		XCTAssertEqual(second, .waiting(uploaded: false))
		XCTAssertEqual(bench.store.load(sending.id)?.state, .copied)
		XCTAssertEqual(server.steps, [.confirm])
	}

	// MARK: - The claim

	func testAnOwnerRenewsItsClaimWhileItWorks() async throws {
		let gate = DispatchSemaphore(value: 0)
		server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: gate))
		let claim = try bench.job()
		let running = Task { await bench.run(claim) }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }

		bench.clock += 50
		bench.sleeper.wake()

		await waitUntil("the claim is renewed") { [self] in
			bench.store.load(claim.id)?.heldUntil == bench.clock.addingTimeInterval(60)
		}
		XCTAssertEqual(bench.sleeper.slept.first, 10)
		gate.signal()
		_ = await running.value
	}

	func testALostClaimWritesNothing() async throws {
		let gate = DispatchSemaphore(value: 0)
		server.answer(.storage, StubURLProtocol.Stub(status: 503).held(until: gate))
		let first = try bench.job()
		let running = Task { await bench.run(first) }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }
		bench.clock += 60
		let second = try bench.claimAgain(first)
		let taken = try XCTUnwrap(bench.store.load(first.id))

		bench.sleeper.wake()

		let ending = await running.value
		XCTAssertEqual(ending, .stopped)
		XCTAssertEqual(bench.store.load(second.id), taken)
		XCTAssertEqual(bench.sessions.sessions.count, 1, "the transfer is left to its new owner")
		gate.signal()
	}

	func testDiscardingAHeldJobStopsItsOwnersTransfer() async throws {
		server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: DispatchSemaphore(value: 0)))
		let claim = try bench.job()
		let running = Task { await bench.run(claim) }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }
		let elsewhere = MediaUploadJobStore(container: bench.container)

		XCTAssertTrue(elsewhere.discard(claim.id))
		bench.sleeper.wake()

		let ending = await running.value
		XCTAssertEqual(ending, .stopped)
		XCTAssertEqual(bench.fileNames(of: claim), [])
		let tasks = await runningTasks(of: bench.sessions.sessions[0])
		XCTAssertEqual(tasks, 0)
	}

	func testDiscardingStopsATransferThisProcessStarted() async throws {
		server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: DispatchSemaphore(value: 0)))
		let claim = try bench.job()
		let running = Task { await bench.run(claim) }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }

		XCTAssertTrue(bench.steps.discard(claim.id))

		let ending = await running.value
		XCTAssertEqual(ending, .stopped)
		XCTAssertEqual(bench.fileNames(of: claim), [])
		XCTAssertEqual(server.records(.confirm).count, 0)
	}

	func testDiscardingDoesNothingOnceAConfirmWasSent() async throws {
		let claim = try bench.stagedJob(.received)

		XCTAssertFalse(bench.steps.discard(claim.id))
		XCTAssertEqual(bench.sessions.sessions.count, 0)
	}

	private func runningTasks(of session: URLSession) async -> Int {
		await withCheckedContinuation { continuation in
			session.getAllTasks { continuation.resume(returning: $0.filter { $0.state == .running }.count) }
		}
	}

	// MARK: - Trying again

	func testTryAgainOnlyConfirms() async throws {
		let quota = MediaUploadFailure(reason: .refused, detail: "Try again tomorrow.", canRetry: true)
		for refusal in [404, 409] {
			server.answer(.confirm, .json(refusal, UploadFixtures.refusal(code: "any", message: "No.")))
			let claim = try bench.stagedJob(.needsAttention(quota))

			try bench.steps.tryAgain(claim)
			let ending = await run(claim)

			try assertFailed(claim, ending, MediaUploadFailure(reason: .shareAgain))
		}
		server.answer(.confirm, ScriptedUploadServer.saved)
		let claim = try bench.stagedJob(.needsAttention(quota))
		try bench.steps.tryAgain(claim)
		let ending = await run(claim)
		assertSaved(claim, ending)
		XCTAssertEqual(server.steps, [.confirm, .confirm, .confirm])
	}

	func testTryAgainLeavesAFinalFailureAlone() async throws {
		let failure = MediaUploadFailure(reason: .tooLarge, detail: "200 MB")
		let claim = try bench.job { $0.move(to: .needsAttention(failure)) }

		try bench.steps.tryAgain(claim)

		XCTAssertEqual(bench.failure(of: claim), failure)
	}

	func testTheAppsPartsOpenSessionsReadTheClockAndMeasureLengths() async throws {
		final class Delegate: NSObject, URLSessionDelegate {}
		let delegate = Delegate()
		let session = MediaUploadParts.makeSession(.ephemeral, delegate)
		defer { session.invalidateAndCancel() }
		XCTAssertTrue(session.delegate === delegate)

		let before = Date()
		XCTAssertGreaterThanOrEqual(MediaUploadParts.now(), before)

		let missing = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mp3")
		let length = await MediaUploadParts.readLength(missing)
		XCTAssertNil(length)
	}

	func testASignInThatCannotBeReadKeepsTheJob() async throws {
		let defaults = bench.tokenDefaults
		StubURLProtocol.setHandler { _, _ in
			defaults.set("not a record", forKey: TokenKey.authRecord.rawValue)
			return .json(200, UploadFixtures.collection(offersUploads: true))
		}
		let claim = try bench.job()

		let ending = await run(claim)

		try assertWaits(claim, ending, uploaded: false)
	}

	func testALostClaimWritesNoRefusal() async throws {
		let gate = DispatchSemaphore(value: 0)
		server.answer(.discover, StubURLProtocol.Stub.json(200, UploadFixtures.collection(offersUploads: false)).held(until: gate))
		let first = try bench.job()
		let running = Task { await bench.run(first) }
		await waitUntil("the discovery starts") { [self] in server.steps.last == .discover }
		bench.clock += 60
		let second = try bench.claimAgain(first)
		let taken = try XCTUnwrap(bench.store.load(first.id))

		gate.signal()

		let ending = await running.value
		XCTAssertEqual(ending, .stopped)
		XCTAssertEqual(bench.store.load(second.id), taken)
	}

	func testAFollowedTransferReportsHowMuchWasSent() async throws {
		let gate = DispatchSemaphore(value: 0)
		server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: gate))
		let first = try bench.job()
		let closing = Task { await bench.run(first) }
		await waitUntil("the send starts") { [self] in server.steps.last == .storage }
		closing.cancel()
		_ = await closing.value

		let second = try bench.claimAgain(first)
		var fractions: [Double] = []
		let following = Task { await bench.steps.run(second, maySend: true) { _, sent in fractions += [sent].compactMap { $0 } } }
		let sessions = bench.sessions
		await waitUntil("the fraction arrives") {
			sessions.delegates[0].urlSession(
				sessions.sessions[0],
				task: sessions.sessions[0].dataTask(with: URL(string: UploadFixtures.storageAddress)!),
				didSendBodyData: 42, totalBytesSent: 42, totalBytesExpectedToSend: 100
			)
			return fractions.contains(0.42)
		}
		gate.signal()

		assertSaved(second, await following.value)
	}
}

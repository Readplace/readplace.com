import XCTest
@testable import Readplace

@MainActor
final class SendSharedFileTests: XCTestCase {
	private lazy var bench = MediaUploadBench()
	private var states: [SendSharedFileState] = []
	private var copyFile: SendSharedFile.CopyFile = { try FileManager.default.copyItem(at: $0, to: $1) }

	override func tearDown() {
		StubURLProtocol.reset()
		super.tearDown()
	}

	private func makeJourney(tokens: TokenStore? = nil, oauth: OAuthService? = nil) -> SendSharedFile {
		SendSharedFile(
			tokens: tokens ?? bench.tokens,
			oauth: oauth ?? bench.oauth,
			store: bench.store,
			steps: bench.steps,
			now: { Date(timeIntervalSinceReferenceDate: 800_000_000) },
			copyFile: copyFile,
			onState: { self.states.append($0) }
		)
	}

	private func shared(
		_ name: String = "Middlemarch.epub", type: String = "org.idpf.epub-container", bytes: Int = 100
	) throws -> SharedFile {
		let address = TestSupport.temporaryContainer().appendingPathComponent(name)
		try Data(count: bytes).write(to: address)
		return try offering(type) { finish in
			finish(address, false, nil)
			return nil
		}
	}

	private func offering(
		_ type: String = "org.idpf.epub-container",
		load: @escaping (@escaping (URL?, Bool, (any Error)?) -> Void) -> Progress?
	) throws -> SharedFile {
		let provider = NSItemProvider()
		provider.registerFileRepresentation(forTypeIdentifier: type, visibility: .all, loadHandler: load)
		return try XCTUnwrap(SharedFile(provider))
	}

	private func onlyJob(line: UInt = #line) throws -> MediaUploadJob {
		XCTAssertEqual(bench.store.loadAll().count, 1, line: line)
		return try XCTUnwrap(bench.store.loadAll().first, line: line)
	}

	private func uploadFiles() -> [String] {
		let folder = bench.container.url.appendingPathComponent("Library/Application Support/media-uploads")
		return (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
	}

	private func holdStorage() -> DispatchSemaphore {
		let gate = DispatchSemaphore(value: 0)
		bench.server.answer(.storage, StubURLProtocol.Stub(status: 201).held(until: gate))
		return gate
	}

	func testASharedBookIsUploadedAndSaved() async throws {
		await makeJourney().run(try shared())

		XCTAssertEqual(states.first, .preparing(name: nil, fraction: nil))
		XCTAssertTrue(states.contains(.preparing(name: "Middlemarch.epub", fraction: nil)))
		XCTAssertTrue(states.contains(.uploading(name: "Middlemarch.epub", sent: 0, total: 100)))
		XCTAssertEqual(states.suffix(2), [.confirming(name: "Middlemarch.epub"), .saved(name: "Middlemarch.epub")])
		XCTAssertEqual(uploadFiles(), [])
		XCTAssertTrue(bench.unseenSave.exists)
	}

	func testShowsHowMuchOfTheFileWasSent() async throws {
		let gate = holdStorage()
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }

		bench.sessions.delegates[0].urlSession(
			bench.sessions.sessions[0],
			task: bench.sessions.sessions[0].dataTask(with: URL(string: UploadFixtures.storageAddress)!),
			didSendBodyData: 42, totalBytesSent: 42, totalBytesExpectedToSend: 100
		)

		await waitUntil("the card moves") { [self] in states.contains(.uploading(name: "Middlemarch.epub", sent: 42, total: 100)) }
		gate.signal()
		await running.value
	}

	func testShowsHowMuchOfTheFileWasFetched() async throws {
		let address = TestSupport.temporaryContainer().appendingPathComponent("Middlemarch.epub")
		try Data(count: 100).write(to: address)
		let fetched = Progress(totalUnitCount: 100)
		var finish: ((URL?, Bool, (any Error)?) -> Void)?
		let file = try offering { finish = $0; return fetched }
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the fetch starts") { finish != nil }

		await waitUntil("the card moves") { [self] in
			fetched.completedUnitCount = 50
			return states.contains { state in
				guard case .preparing(nil, let fraction?) = state else { return false }
				return fraction > 0
			}
		}

		finish?(address, false, nil)
		await running.value
		XCTAssertEqual(states.last, .saved(name: "Middlemarch.epub"))
	}

	// MARK: - Before any copy

	func testASignedOutShareCopiesAndRequestsNothing() async throws {
		bench.tokens.clear()

		await makeJourney().run(try shared())

		XCTAssertEqual(states, [.notSignedIn])
		XCTAssertEqual(uploadFiles(), [])
		XCTAssertEqual(bench.server.steps, [])
	}

	func testAnUnreadableKeychainCopiesAndRequestsNothing() async throws {
		let locked = TokenStore(storage: FailingTokenStorage(failing: Set(TokenKey.allCases)))

		await makeJourney(tokens: locked).run(try shared())

		XCTAssertEqual(states, [.storageUnavailable(errSecMissingEntitlement)])
		XCTAssertEqual(uploadFiles(), [])
		XCTAssertEqual(bench.server.steps, [])
	}

	func testAFileTheAppNeverHandsOverCannotBeOpened() async throws {
		let file = try offering { finish in
			finish(nil, false, CocoaError(.fileReadNoSuchFile))
			return nil
		}

		await makeJourney().run(file)

		XCTAssertEqual(states.last, .failed(name: nil, reason: .fileUnreadable, detail: nil))
		XCTAssertEqual(uploadFiles(), [])
	}

	func testACopyThatFailsLeavesNoJob() async throws {
		copyFile = { _, _ in throw CocoaError(.fileReadNoPermission) }

		await makeJourney().run(try shared())

		XCTAssertEqual(states.last, .failed(name: "Middlemarch.epub", reason: .fileUnreadable, detail: nil))
		XCTAssertEqual(uploadFiles(), [])
	}

	// MARK: - How it ends

	func testAFileSharedOfflineKeepsItsJob() async throws {
		bench.server.fail(.discover, .notConnectedToInternet)

		await makeJourney().run(try shared())

		XCTAssertEqual(states.last, .waiting(name: "Middlemarch.epub"))
		let job = try onlyJob()
		XCTAssertEqual(job.state, .copied)
		XCTAssertEqual(job.byteLength, 100)
		XCTAssertNil(job.heldBy)
	}

	func testAConfirmThatCouldNotBeReachedSaysTheFileIsUploaded() async throws {
		bench.server.fail(.confirm, .timedOut)

		await makeJourney().run(try shared())

		XCTAssertEqual(states.last, .uploaded(name: "Middlemarch.epub"))
		XCTAssertEqual(try onlyJob().state, .received)
	}

	func testARefusedFileLeavesNoJob() async throws {
		await makeJourney().run(try shared(bytes: 0))

		XCTAssertEqual(states.last, .failed(name: "Middlemarch.epub", reason: .empty, detail: nil))
		XCTAssertEqual(uploadFiles(), [])
	}

	func testAQuotaRefusalKeepsTheJobForTheApp() async throws {
		bench.server.answer(.confirm, .json(422, UploadFixtures.refusal(code: "book-quota", message: "Try again tomorrow.")))

		await makeJourney().run(try shared())

		XCTAssertEqual(states.last, .failed(name: "Middlemarch.epub", reason: .refused, detail: "Try again tomorrow."))
		XCTAssertEqual(try onlyJob().failure?.canRetry, true)
	}

	func testAFullDiskLeavesNoFileBehind() async throws {
		let write: (URL) throws -> Void = { url in
			try Data("half".utf8).write(to: url)
			throw CocoaError(.fileWriteOutOfSpace)
		}
		copyFile = { try write($1) }
		await makeJourney().run(try shared())
		XCTAssertEqual(states.last, .failed(name: "Middlemarch.epub", reason: .noSpace, detail: nil))
		XCTAssertEqual(uploadFiles(), [])

		copyFile = { try FileManager.default.copyItem(at: $0, to: $1) }
		bench.writeBody = { try write($1) }
		await makeJourney().run(try shared())
		XCTAssertEqual(states.last, .failed(name: "Middlemarch.epub", reason: .noSpace, detail: nil))
		XCTAssertEqual(uploadFiles(), [])
	}

	// MARK: - Cancelling

	func testCancelWhileTheFileIsFetchedEndsCancelled() async throws {
		var finish: ((URL?, Bool, (any Error)?) -> Void)?
		let file = try offering { finish = $0; return nil }
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the fetch starts") { finish != nil }

		journey.cancel()
		finish?(nil, false, CocoaError(.userCancelled))
		await running.value

		XCTAssertEqual(states.last, .cancelled)
		XCTAssertEqual(uploadFiles(), [])
	}

	func testCancelDuringTheCopyEndsCancelledAndLeavesNoFile() async throws {
		let copying = DispatchSemaphore(value: 0)
		let cancelled = DispatchSemaphore(value: 0)
		copyFile = { source, destination in
			copying.signal()
			_ = cancelled.wait(timeout: .now() + 2)
			try FileManager.default.copyItem(at: source, to: destination)
		}
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the copy starts") { copying.wait(timeout: .now()) == .success }

		journey.cancel()
		cancelled.signal()
		await running.value

		XCTAssertEqual(states.last, .cancelled)
		XCTAssertEqual(uploadFiles(), [])
		XCTAssertEqual(bench.server.steps, [])
	}

	func testCancelDeletesTheJobAndNeverConfirms() async throws {
		_ = holdStorage()
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }

		journey.cancel()
		await running.value

		XCTAssertEqual(states.last, .cancelled)
		XCTAssertEqual(uploadFiles(), [])
		XCTAssertEqual(bench.server.records(.confirm).count, 0)
	}

	func testCancelAfterAConfirmWasSentLetsItFinish() async throws {
		let gate = DispatchSemaphore(value: 0)
		bench.server.answer(.confirm, ScriptedUploadServer.saved.held(until: gate))
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the confirm is sent") { [self] in bench.server.steps.last == .confirm }

		journey.cancel()
		gate.signal()
		await running.value

		XCTAssertEqual(states.last, .saved(name: "Middlemarch.epub"))
	}

	// MARK: - Closing the card

	func testClosingReleasesTheJob() async throws {
		_ = holdStorage()
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }
		let shown = states

		await journey.close()

		let job = try onlyJob()
		XCTAssertEqual(job.state, .sending)
		XCTAssertNil(job.heldBy)
		XCTAssertNil(job.heldUntil)
		await running.value
		XCTAssertEqual(states, shown, "a closing card shows nothing new")
	}

	func testClosingDuringAConfirmKeepsTheClaim() async throws {
		bench.server.answer(.confirm, ScriptedUploadServer.saved.held(until: DispatchSemaphore(value: 0)))
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the confirm is sent") { [self] in bench.server.steps.last == .confirm }

		await journey.close()
		await running.value

		let job = try onlyJob()
		XCTAssertNil(bench.store.claim(job.id, now: bench.clock.addingTimeInterval(59)))
		XCTAssertNotNil(bench.store.claim(job.id, now: bench.clock.addingTimeInterval(60)))
	}

	private func closeDuringTheCopy(bytes: Int) async throws {
		let copying = DispatchSemaphore(value: 0)
		let closed = DispatchSemaphore(value: 0)
		copyFile = { source, destination in
			copying.signal()
			_ = closed.wait(timeout: .now() + 2)
			try FileManager.default.copyItem(at: source, to: destination)
		}
		let file = try shared(bytes: bytes)
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the copy starts") { copying.wait(timeout: .now()) == .success }
		await journey.close()
		closed.signal()
		await running.value
	}

	func testClosingDuringTheCopyLeavesACopiedJobUnclaimed() async throws {
		try await closeDuringTheCopy(bytes: 100)

		let job = try onlyJob()
		XCTAssertEqual(job.state, .copied)
		XCTAssertNil(job.heldBy)
		XCTAssertEqual(bench.server.steps, [])
	}

	func testAFailureTheAppFoundAfterTheCardClosedIsKept() async throws {
		_ = holdStorage()
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }
		bench.clock += 60
		let claim = try XCTUnwrap(bench.store.claim(try onlyJob().id, now: bench.clock))
		try bench.store.update(claim, now: bench.clock) { $0.move(to: .needsAttention(MediaUploadFailure(reason: .shareAgain))) }

		await journey.close()
		await running.value

		XCTAssertEqual(try onlyJob().failure?.reason, .shareAgain)
	}

	func testALongCopyKeepsItsClaim() async throws {
		let copying = DispatchSemaphore(value: 0)
		let copied = DispatchSemaphore(value: 0)
		copyFile = { source, destination in
			copying.signal()
			_ = copied.wait(timeout: .now() + 2)
			try FileManager.default.copyItem(at: source, to: destination)
		}
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the copy starts") { copying.wait(timeout: .now()) == .success }
		await waitUntil("it waits to renew") { [self] in bench.sleeper.slept == [10] }

		bench.clock += 500
		bench.sleeper.wake()

		await waitUntil("the claim is renewed") { [self] in
			bench.store.loadAll().first?.heldUntil == bench.clock.addingTimeInterval(60)
		}
		copied.signal()
		await running.value
		XCTAssertEqual(states.last, .saved(name: "Middlemarch.epub"))
	}

	func testClosingBeforeAnyTransferReturnsAtOnce() async {
		await makeJourney().close()

		XCTAssertEqual(states, [])
	}

	// MARK: - The app took over

	private func takeOver(_ change: (inout MediaUploadJob) -> Void) async throws -> SendSharedFileState? {
		_ = holdStorage()
		let file = try shared()
		let journey = makeJourney()
		let running = Task { await journey.run(file) }
		await waitUntil("the send starts") { [self] in bench.server.steps.last == .storage }
		bench.clock += 60
		let claim = try XCTUnwrap(bench.store.claim(try onlyJob().id, now: bench.clock))
		try bench.store.update(claim, now: bench.clock, change)
		bench.sleeper.wake()
		await running.value
		try? bench.store.remove(claim)
		StubURLProtocol.reset()
		bench.server.start()
		return states.last
	}

	func testACardWhoseClaimWasTakenStopsShowingProgress() async throws {
		let stillSending = try await takeOver { _ in }
		XCTAssertEqual(stillSending, .waiting(name: "Middlemarch.epub"))

		let received = try await takeOver { $0.move(to: .received) }
		XCTAssertEqual(received, .uploaded(name: "Middlemarch.epub"))

		let failed = try await takeOver { $0.move(to: .needsAttention(MediaUploadFailure(reason: .shareAgain))) }
		XCTAssertEqual(failed, .failed(name: "Middlemarch.epub", reason: .shareAgain, detail: nil))
	}
}

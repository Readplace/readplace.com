import XCTest
@testable import Readplace

final class MediaUploadJobStoreTests: XCTestCase {
	private let container = AppGroupContainer(url: TestSupport.temporaryContainer())
	private let start = Date(timeIntervalSinceReferenceDate: 1_000)
	private lazy var store = MediaUploadJobStore(container: container)

	private var folder: URL {
		container.url.appendingPathComponent("Library/Application Support/media-uploads", isDirectory: true)
	}

	private func names() throws -> [String] {
		try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
	}

	private func create(now: Date? = nil, fileName: String = "A Book.EPUB") throws -> MediaUploadClaim {
		try store.create(accountEpoch: "epoch-1", fileName: fileName, byteLength: 42, now: now ?? start)
	}

	private func addFiles(to claim: MediaUploadClaim) throws {
		let job = try XCTUnwrap(store.load(claim.id))
		try Data("source".utf8).write(to: store.sourceURL(of: job.id, fileName: job.fileName))
		try Data("body".utf8).write(to: store.newBodyURL(for: claim))
	}

	private func assertLost(
		_ expected: MediaUploadClaimLost, line: UInt = #line, _ work: () throws -> Void
	) {
		XCTAssertThrowsError(try work(), line: line) { error in
			XCTAssertEqual(error as? MediaUploadClaimLost, expected, line: line)
		}
	}

	func testANewJobIsHeldByItsCreatorBeforeAnyFileExists() throws {
		let claim = try create()

		XCTAssertEqual(try names(), ["\(claim.id.raw).json"])
		let job = try XCTUnwrap(store.load(claim.id))
		XCTAssertEqual(job.state, .copying)
		XCTAssertEqual(job.accountEpoch, "epoch-1")
		XCTAssertEqual(job.fileName, "A Book.EPUB")
		XCTAssertEqual(job.byteLength, 42)
		XCTAssertEqual(job.heldBy, claim.heldBy)
		XCTAssertEqual(job.heldUntil, start.addingTimeInterval(60))
		XCTAssertEqual(store.sourceURL(of: job.id, fileName: job.fileName).lastPathComponent, "\(claim.id.raw).source.EPUB")
		XCTAssertEqual(store.newBodyURL(for: claim).lastPathComponent, "\(claim.id.raw).\(claim.heldBy).multipart")
		XCTAssertNil(store.bodyURL(of: job))
	}

	func testASecondClaimFailsWhileTheFirstHolds() throws {
		let first = try create()

		XCTAssertNil(store.claim(first.id, now: start.addingTimeInterval(59)))

		try store.renew(first, now: start.addingTimeInterval(50))
		XCTAssertNil(store.claim(first.id, now: start.addingTimeInterval(109)), "a renewal starts the minute again")
	}

	func testAClaimThatRanOutCanBeTaken() throws {
		let first = try create()
		let later = start.addingTimeInterval(60)

		let second = try XCTUnwrap(store.claim(first.id, now: later))

		assertLost(.taken) { try store.renew(first, now: later) }
		assertLost(.taken) { try store.update(first, now: later) { $0.move(to: .copied) } }
		assertLost(.taken) { try store.release(first) }
		assertLost(.taken) { try store.remove(first) }
		XCTAssertEqual(store.load(first.id)?.state, .copying)
		XCTAssertEqual(store.load(first.id)?.heldBy, second.heldBy)
	}

	func testAnOwnerWhoseTimeRanOutGoesOnIfNobodyTookOver() throws {
		let claim = try create()

		XCTAssertNoThrow(try store.renew(claim, now: start.addingTimeInterval(600)))
		XCTAssertEqual(store.load(claim.id)?.heldUntil, start.addingTimeInterval(660))
	}

	func testTwoStoresOnOneFolderSeeTheSameClaim() throws {
		let claim = try create()
		let other = MediaUploadJobStore(container: container)

		XCTAssertNil(other.claim(claim.id, now: start))
		try store.release(claim)
		XCTAssertNotNil(other.claim(claim.id, now: start))
		XCTAssertNil(store.claim(claim.id, now: start))
	}

	func testReleaseAfterAnUnansweredConfirmKeepsTheClaimForAMinute() throws {
		let claim = try create()
		try store.update(claim, now: start) { $0.confirmSentAt = start.addingTimeInterval(10) }

		try store.release(claim)

		XCTAssertNil(store.claim(claim.id, now: start.addingTimeInterval(69)))
		XCTAssertNotNil(store.claim(claim.id, now: start.addingTimeInterval(70)))
	}

	func testMarkReceivedIgnoresAnOlderAttempt() throws {
		let claim = try create()
		try store.update(claim, now: start) { $0.move(to: .sending); $0.attempt = 2 }

		store.markReceived(claim.id, attempt: 1)
		XCTAssertEqual(store.load(claim.id)?.state, .sending)

		store.markReceived(claim.id, attempt: 2)
		XCTAssertEqual(store.load(claim.id)?.state, .received)
	}

	func testMarkReceivedNeedsNoClaim() throws {
		let claim = try create()
		try store.update(claim, now: start) { $0.move(to: .sending); $0.attempt = 1 }
		try store.release(claim)

		store.markReceived(claim.id, attempt: 1)

		XCTAssertEqual(store.load(claim.id)?.state, .received)
		XCTAssertNil(store.load(claim.id)?.heldBy)
	}

	func testMarkReceivedMovesOnlyAJobThatIsSending() throws {
		let claim = try create()
		try store.update(claim, now: start) { $0.move(to: .copied); $0.attempt = 1 }

		store.markReceived(claim.id, attempt: 1)

		XCTAssertEqual(store.load(claim.id)?.state, .copied)
	}

	func testRemoveDeletesEveryFileOfTheJob() throws {
		let claim = try create()
		let neighbour = try create()
		try addFiles(to: claim)

		try store.remove(claim)

		XCTAssertEqual(try names(), ["\(neighbour.id.raw).json"])
	}

	func testNeedsAttentionKeepsOnlyTheRecord() throws {
		let claim = try create()
		try addFiles(to: claim)

		let job = try store.update(claim, now: start) {
			$0.move(to: .needsAttention(MediaUploadFailure(reason: .tooLarge, detail: "200 MB")))
		}

		XCTAssertEqual(job.failure, MediaUploadFailure(reason: .tooLarge, detail: "200 MB", canRetry: false))
		XCTAssertEqual(try names(), ["\(claim.id.raw).json"])
	}

	func testDiscardNeedsNoClaim() throws {
		let claim = try create()
		try addFiles(to: claim)

		XCTAssertTrue(store.discard(claim.id))
		XCTAssertEqual(try names(), [])

		try Data("late".utf8).write(to: store.newBodyURL(for: claim))
		assertLost(.removed) { try store.renew(claim, now: start) }
		XCTAssertEqual(try names(), [], "an owner that wrote after the cancel leaves nothing behind")
		assertLost(.removed) { try store.update(claim, now: start) { $0.move(to: .copied) } }
		XCTAssertEqual(try names(), [], "nothing brings the record back")
		XCTAssertTrue(store.discard(claim.id), "a job already gone is discarded")
	}

	func testDiscardDoesNothingOnceAConfirmWasSent() throws {
		let confirmed = try create()
		try store.update(confirmed, now: start) { $0.move(to: .sending); $0.confirmSentAt = start }
		let received = try create()
		try store.update(received, now: start) { $0.move(to: .received) }
		let refused = try create()
		try store.update(refused, now: start) {
			$0.confirmSentAt = start
			$0.move(to: .needsAttention(MediaUploadFailure(reason: .mayAlreadyBeSaved)))
		}

		XCTAssertFalse(store.discard(confirmed.id))
		XCTAssertFalse(store.discard(received.id))
		XCTAssertTrue(store.discard(refused.id), "a reader can always dismiss what they have read")
		XCTAssertEqual(Set(store.loadAll().map(\.id)), [confirmed.id, received.id])
	}

	func testAMissingFolderHasNoJobs() {
		XCTAssertEqual(store.loadAll(), [])
		XCTAssertNil(store.load(MediaUploadId(raw: "gone")))
		XCTAssertNil(store.claim(MediaUploadId(raw: "gone"), now: start))
	}

	func testSkipsARecordItCannotRead() throws {
		let second = try create(now: start.addingTimeInterval(1))
		let first = try create(now: start)
		try Data("{}".utf8).write(to: folder.appendingPathComponent("broken.json"))

		XCTAssertEqual(store.loadAll().map(\.id), [first.id, second.id], "oldest first, held or not")
		XCTAssertFalse(store.discard(MediaUploadId(raw: "broken")))
	}

	func testEachStateSurvivesItsRecord() throws {
		let states: [MediaUploadState] = [
			.copying, .copied, .sending, .received,
			.needsAttention(MediaUploadFailure(reason: .refused, detail: "No.", canRetry: true)),
		]
		for state in states {
			let claim = try create()
			let written = try store.update(claim, now: start) { job in
				job.move(to: state)
				job.selfHref = "/upload/1"
				job.confirm = UploadConfirm(href: "/upload/1/received", method: "POST")
				job.storageHref = URL(string: "https://storage.example.com/media")
				job.stagedAt = start
				job.bodyName = "a.multipart"
				job.contentType = "multipart/form-data; boundary=b"
				job.confirmOnly = true
			}
			XCTAssertEqual(store.load(claim.id), written)
			XCTAssertEqual(written.state, state)
			XCTAssertEqual(store.bodyURL(of: written), folder.appendingPathComponent("a.multipart"))
		}
	}

	func testAChangeOfStateStartsTheCountOfTriesAgain() throws {
		let claim = try create()
		let waiting = try store.update(claim, now: start) { $0.tries = 3; $0.nextTryAt = start; $0.move(to: .copying) }
		XCTAssertEqual(waiting.tries, 3)

		let moved = try store.update(claim, now: start) { $0.move(to: .copied) }

		XCTAssertEqual(moved.tries, 0)
		XCTAssertNil(moved.nextTryAt)
	}

	func testPurgingEmptiesTheFolderWhoeverHoldsAClaim() throws {
		try addFiles(to: create())
		_ = try create()

		store.purgeAll()

		XCTAssertEqual(try names(), [])
		XCTAssertTrue(FileManager.default.fileExists(atPath: container.url.appendingPathComponent("media-uploads.lock").path))
	}

	func testTheFolderIsLeftOutOfBackups() throws {
		_ = try create()

		let values = try URL(fileURLWithPath: folder.path).resourceValues(forKeys: [.isExcludedFromBackupKey])
		XCTAssertEqual(values.isExcludedFromBackup, true)
	}

	func testTheFolderAsksForProtectionUntilFirstUnlock() throws {
		let files = AttributeRecordingFileManager()
		let store = MediaUploadJobStore(container: container, files: files)

		_ = try store.create(accountEpoch: "epoch-1", fileName: "a.mp3", byteLength: 1, now: start)

		XCTAssertEqual(files.protections, [.completeUntilFirstUserAuthentication])
	}
}

private final class AttributeRecordingFileManager: FileManager {
	private(set) var protections: [FileProtectionType?] = []

	override func createDirectory(
		at url: URL, withIntermediateDirectories createIntermediates: Bool, attributes: [FileAttributeKey: Any]? = nil
	) throws {
		protections.append(attributes?[.protectionKey] as? FileProtectionType)
		try super.createDirectory(at: url, withIntermediateDirectories: createIntermediates, attributes: nil)
	}
}

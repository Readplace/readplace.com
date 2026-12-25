import XCTest
@testable import Readplace

final class SharedFileLockTests: XCTestCase {
	private struct Unavailable: Error {}
	private struct WorkFailed: Error {}

	private func lock(at path: URL) -> SharedFileLock {
		SharedFileLock(url: { path }, unavailable: Unavailable())
	}

	func testASecondHolderWaitsUntilTheFirstIsDone() throws {
		let path = TestSupport.temporaryContainer().appendingPathComponent("a.lock")
		let first = lock(at: path)
		let second = lock(at: path)
		let secondStarted = DispatchSemaphore(value: 0)
		let secondDone = expectation(description: "the second holder ran")
		var order: [String] = []

		try first.withLock {
			DispatchQueue.global().async {
				secondStarted.signal()
				try? second.withLock { order.append("second") }
				secondDone.fulfill()
			}
			secondStarted.wait()
			Thread.sleep(forTimeInterval: 0.1)
			order.append("first")
		}

		wait(for: [secondDone], timeout: 5)
		XCTAssertEqual(order, ["first", "second"])
	}

	func testALockFileThatCannotBeOpenedThrowsTheGivenError() {
		let missing = TestSupport.temporaryContainer().appendingPathComponent("missing/a.lock")
		var ran = false

		XCTAssertThrowsError(try lock(at: missing).withLock { ran = true }) { error in
			XCTAssertTrue(error is Unavailable, "got \(error)")
		}
		XCTAssertFalse(ran, "work that needs the lock must not run without it")
	}

	func testTheLockIsFreeAfterTheWorkThrows() throws {
		let path = TestSupport.temporaryContainer().appendingPathComponent("a.lock")

		XCTAssertThrowsError(try lock(at: path).withLock { throw WorkFailed() }) { error in
			XCTAssertTrue(error is WorkFailed, "got \(error)")
		}

		XCTAssertEqual(try lock(at: path).withLock { "free" }, "free")
	}
}

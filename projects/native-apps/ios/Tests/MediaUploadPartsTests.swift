import XCTest
@testable import Readplace

@MainActor
final class MediaUploadPartsTests: XCTestCase {
	func testTheSleepLastsAsLongAsItWasAsked() async throws {
		let started = Date()

		try await MediaUploadParts.sleep(0.05)

		XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(started), 0.05)
	}
}

import UIKit
import XCTest
@testable import Readplace

@MainActor
final class BackgroundSessionAppDelegateTests: XCTestCase {

	func testHandsTheSystemsSessionAndHandlerStraightThrough() {
		let events = FakeBackgroundSessionEvents()
		let mediaUploads = FakeBackgroundSessionEvents()
		let delegate = BackgroundSessionAppDelegate(events: events, mediaUploads: mediaUploads)
		var drained = false

		delegate.application(
			UIApplication.shared,
			handleEventsForBackgroundURLSession: "com.readplace.ShareExtension.upload.abc",
			completionHandler: { drained = true }
		)

		XCTAssertEqual(events.resumedIdentifiers, ["com.readplace.ShareExtension.upload.abc"])
		XCTAssertFalse(drained, "the handler belongs to the session, not to the delegate that forwarded it")
		events.drains.first?()
		XCTAssertTrue(drained, "and it is the very handler the system handed over")
		XCTAssertEqual(mediaUploads.resumedIdentifiers, [])
	}

	func testRoutesASharedFileSessionToTheMediaUploads() {
		let events = FakeBackgroundSessionEvents()
		let mediaUploads = FakeBackgroundSessionEvents()
		let delegate = BackgroundSessionAppDelegate(events: events, mediaUploads: mediaUploads)

		delegate.application(
			UIApplication.shared,
			handleEventsForBackgroundURLSession: "com.readplace.ShareExtension.media.abc.1",
			completionHandler: {}
		)

		XCTAssertEqual(mediaUploads.resumedIdentifiers, ["com.readplace.ShareExtension.media.abc.1"])
		XCTAssertEqual(events.resumedIdentifiers, [])
	}
}

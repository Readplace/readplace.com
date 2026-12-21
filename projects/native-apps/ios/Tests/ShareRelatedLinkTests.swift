import UIKit
import XCTest
@testable import Readplace

@MainActor
final class ShareRelatedLinkTests: XCTestCase {
	private let base = "https://readplace.com"
	private let related = SirenLink(rel: ["related"], href: "/next?platform=ios", title: "Account")

	func testUsesOnlyATitledRelatedLinkOnTheConfiguredServer() throws {
		let ignored = [
			SirenLink(rel: ["read"], href: "/other", title: "Article"),
			SirenLink(rel: ["related"], href: "/other", title: " "),
			SirenLink(rel: ["related"], href: "//external.example", title: "Unsafe"),
			SirenLink(rel: ["related"], href: "https://external.example", title: "Foreign"),
			SirenLink(rel: ["related"], href: "https://u@readplace.com", title: "User info"),
		]
		XCTAssertNil(ShareRelatedLink.first(in: ignored, baseURL: base, session: nil))
		XCTAssertNil(ShareRelatedLink.first(in: [related], baseURL: "https://[", session: nil))
		let link = try XCTUnwrap(ShareRelatedLink.first(in: ignored + [related], baseURL: base, session: nil))
		XCTAssertEqual(link.title, "Account")
		XCTAssertEqual(link.url.absoluteString, base + "/next?platform=ios")
		XCTAssertTrue(link.permitsNavigation(to: URL(string: base + "/another")!))
		for other in ["http://readplace.com", "https://readplace.com:4000", "https://external.example", "readplace://account/logout"] {
			XCTAssertFalse(link.permitsNavigation(to: URL(string: other)!))
		}
		let foreign = SirenAction(name: "create-session", href: "https://foreign.example", method: "POST", title: nil, type: nil, fields: nil)
		XCTAssertNil(ShareRelatedLink.first(in: [related], baseURL: base, session: foreign))
	}

	func testTheActionAndCloseButtonAreOnlyOfferedTogetherWithAServerLink() throws {
		let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 667))
		let card = ShareStatusCard()
		card.mount(in: window)
		window.makeKeyAndVisible()
		defer { window.isHidden = true }
		card.setStatus("Saving")
		XCTAssertFalse(card.spinner.isHidden)
		card.paint(.saved([]), related: nil)
		XCTAssertTrue(card.relatedButton.isHidden)
		XCTAssertTrue(card.closeButton.isHidden)

		let link = try XCTUnwrap(ShareRelatedLink.first(in: [related], baseURL: base, session: nil))
		card.paint(.dailySaveLimitReached("You've reached today's limit for new saves."), related: link)
		window.layoutIfNeeded()
		XCTAssertFalse(card.relatedButton.isHidden)
		XCTAssertFalse(card.closeButton.isHidden)
		XCTAssertEqual(card.relatedButton.configuration?.title, "Account")
		XCTAssertGreaterThanOrEqual(card.relatedButton.bounds.height, 44)
		XCTAssertGreaterThanOrEqual(card.closeButton.bounds.height, 44)
		XCTAssertTrue(card.card.bounds.contains(card.relatedButton.convert(card.relatedButton.bounds, to: card.card)))
	}
}

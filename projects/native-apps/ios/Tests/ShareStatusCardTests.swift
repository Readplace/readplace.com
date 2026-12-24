import UIKit
import XCTest
@testable import Readplace

@MainActor
final class ShareStatusCardTests: XCTestCase {
	private static let styles: [UIUserInterfaceStyle] = [.light, .dark]

	func testThePdfCardMatchesItsPictures() {
		for style in Self.styles {
			let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 360))
			let backdrop = UIView(frame: window.bounds)
			backdrop.backgroundColor = .systemGroupedBackground
			window.addSubview(backdrop)
			let status = ShareStatusCard()
			status.mount(in: backdrop)
			window.makeKeyAndVisible()
			defer { window.isHidden = true }

			status.paint(.pdfNeedsLink, related: nil)
			window.layoutIfNeeded()

			assertHostIsNeutral()
			assertLayoutIsStable(backdrop, [status.card, status.iconView, status.titleGroup])
			assertMatchesBaseline(backdrop, checkpoint: "pdf-without-link", style: style)
		}
	}
}

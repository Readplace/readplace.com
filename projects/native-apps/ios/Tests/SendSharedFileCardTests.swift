import UIKit
import XCTest
@testable import Readplace

@MainActor
final class SendSharedFileCardTests: XCTestCase {
	private static let portrait = CGSize(width: 390, height: 700)
	private static let landscape = CGSize(width: 667, height: 375)
	private static let touchTargetFloor = 44.0
	private static let name = "Middlemarch.epub"
	private static let megabyte = 1_048_576
	private static let uploading = SendSharedFileState.uploading(name: name, sent: 42 * megabyte, total: 100 * megabyte)
	private static let kinds = "Book: EPUB, DRM-free, up to 200 MB.\nAudio: MP3 or M4A, up to 256 MB.\nVideo: MP4, up to 2 GB."

	private static let pictures: [(checkpoint: String, state: SendSharedFileState)] = [
		("preparing", .preparing(name: name, fraction: nil)),
		("uploading", uploading),
		("saving", .confirming(name: name)),
		("saved", .saved(name: name)),
		("uploaded", .uploaded(name: name)),
		("waiting", .waiting(name: name)),
		("unsupported-type", .failed(name: "Holiday.mov", reason: .unsupportedType, detail: kinds)),
		("too-long", .failed(name: "Lecture.mp3", reason: .tooLong, detail: "20 minutes left today")),
		("refused", .failed(name: name, reason: .refused, detail: "You've used today's book uploads. Try again tomorrow.")),
	]
	private static let largestText = "uploading-largest-text"

	private var windows: [UIWindow] = []
	private var announced: [String] = []
	private var cancels = 0
	private var closes = 0

	override func tearDown() async throws {
		windows.forEach { $0.isHidden = true }
		windows = []
	}

	private func mount(size: CGSize = portrait, largestText: Bool = false) -> (card: SendSharedFileCard, backdrop: UIView) {
		let card = SendSharedFileCard(
			onCancel: { [unowned self] in cancels += 1 },
			onClose: { [unowned self] in closes += 1 },
			announce: { [unowned self] in announced.append($0) }
		)
		if largestText, #available(iOS 17.0, *) {
			card.view.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge
		}
		let window = UIWindow(frame: CGRect(origin: .zero, size: size))
		let backdrop = UIView(frame: window.bounds)
		backdrop.backgroundColor = .systemGroupedBackground
		card.view.frame = backdrop.bounds
		backdrop.addSubview(card.view)
		window.addSubview(backdrop)
		window.makeKeyAndVisible()
		windows.append(window)
		return (card, backdrop)
	}

	private func show(_ state: SendSharedFileState, on card: SendSharedFileCard) throws {
		card.show(try XCTUnwrap(SendSharedFilePresentation(state)))
		card.view.layoutIfNeeded()
	}

	private func frame(of view: UIView, in card: SendSharedFileCard) -> CGRect {
		view.convert(view.bounds, to: card.card)
	}

	func testTheBarSpeaksItsTitleAndPercentage() throws {
		let (card, _) = mount()

		try show(Self.uploading, on: card)

		XCTAssertEqual(card.bar.isHidden, false)
		XCTAssertEqual(card.bar.accessibilityLabel, "Uploading Middlemarch.epub")
		XCTAssertEqual(card.bar.accessibilityValue, "42% complete")
		XCTAssertEqual(card.bar.progress, 0.42, accuracy: 0.001)
		XCTAssertEqual(card.bar.bounds.height, 6, accuracy: 0.5)
	}

	func testEveryControlClearsTheTouchTargetFloor() throws {
		let (card, _) = mount()

		try show(Self.uploading, on: card)

		for button in [card.cancelButton, card.closeButton] {
			XCTAssertGreaterThanOrEqual(button.bounds.height, Self.touchTargetFloor)
			XCTAssertGreaterThanOrEqual(button.bounds.width, Self.touchTargetFloor)
		}
	}

	func testTheButtonsReportTheirTaps() throws {
		let (card, _) = mount()
		try show(Self.uploading, on: card)

		card.cancelButton.sendActions(for: .touchUpInside)
		card.closeButton.sendActions(for: .touchUpInside)
		card.closeButton.sendActions(for: .touchUpInside)

		XCTAssertEqual([cancels, closes], [1, 2])
	}

	func testButtonsStayOnScreenAtTheLargestTextSize() throws {
		guard #available(iOS 17.0, *) else { throw XCTSkip("trait overrides need iOS 17") }
		for size in [Self.portrait, Self.landscape] {
			let (card, backdrop) = mount(size: size, largestText: true)

			try show(Self.uploading, on: card)

			XCTAssertGreaterThan(card.scroll.contentSize.height, 0)
			XCTAssertTrue(backdrop.bounds.contains(card.card.frame), "the card runs off a \(size) screen")
			for button in [card.cancelButton, card.closeButton] {
				XCTAssertTrue(card.card.bounds.contains(frame(of: button, in: card)), "a button leaves the card at \(size)")
			}
			XCTAssertLessThanOrEqual(frame(of: card.scroll, in: card).maxY, frame(of: card.cancelButton, in: card).minY)
		}
	}

	func testCancelIsHiddenWhileSaving() throws {
		let (card, _) = mount()

		try show(Self.uploading, on: card)
		XCTAssertEqual([card.cancelButton.isHidden, card.closeButton.isHidden], [false, false])

		try show(.confirming(name: Self.name), on: card)
		XCTAssertEqual([card.cancelButton.isHidden, card.closeButton.isHidden], [true, false])

		try show(.preparing(name: nil, fraction: nil), on: card)
		XCTAssertEqual([card.cancelButton.isHidden, card.closeButton.isHidden], [false, true])
	}

	func testEachEndStateIsAnnouncedOnce() throws {
		let (card, _) = mount()

		try show(.preparing(name: nil, fraction: nil), on: card)
		try show(Self.uploading, on: card)
		try show(.confirming(name: Self.name), on: card)
		try show(.saved(name: Self.name), on: card)
		try show(.saved(name: Self.name), on: card)

		XCTAssertEqual(announced, ["Saved to Readplace\nMiddlemarch.epub"])
	}

	func testEachStateMatchesItsPictures() throws {
		for (checkpoint, state) in Self.pictures {
			try assertPicture(checkpoint, state, largestText: false)
		}
	}

	func testUploadingAtTheLargestTextSizeMatchesItsPictures() throws {
		guard #available(iOS 17.0, *) else { throw XCTSkip("trait overrides need iOS 17") }
		try assertPicture(Self.largestText, Self.uploading, largestText: true)
	}

	private func assertPicture(_ checkpoint: String, _ state: SendSharedFileState, largestText: Bool) throws {
		for style in [UIUserInterfaceStyle.light, .dark] {
			let (card, backdrop) = mount(largestText: largestText)
			try show(state, on: card)
			let spinnerHidden = card.spinner.isHidden
			card.spinner.hidesWhenStopped = false
			card.spinner.stopAnimating()
			card.spinner.isHidden = spinnerHidden
			assertHostIsNeutral()
			assertLayoutIsStable(backdrop, [card.card, card.scroll, card.titleLabel, card.captionLabel])
			assertMatchesBaseline(backdrop, checkpoint: checkpoint, style: style)
		}
	}
}

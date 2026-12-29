import SwiftUI
import UIKit
import XCTest

@testable import Readplace

@MainActor
final class ListenBarSnapshotTests: XCTestCase {
	private static let width = 390.0

	private static let checkpoints: [(name: String, style: UIUserInterfaceStyle)] = [
		("speaking", .light),
		("speaking", .dark),
		("paused", .light),
		("paused", .dark),
		("finished", .light),
		("finished", .dark),
		("no-voice", .light),
		("no-voice", .dark),
		("stopped", .light),
		("stopped", .dark),
		("speaking-largest-text", .light),
		("speaking-largest-text", .dark),
	]

	func testSpeakingOffersPauseBetweenTheTwoSkips() {
		let view = mount(bar(.speaking))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "speaking", style: .light)
	}

	func testSpeakingOffersPauseBetweenTheTwoSkipsInDarkMode() {
		let view = mount(bar(.speaking))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "speaking", style: .dark)
	}

	func testPausedOffersPlayAndNamesThePageOnASecondLine() {
		let view = mount(bar(.paused, pageLabel: "Page 2 of 9"))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "paused", style: .light)
	}

	func testPausedOffersPlayAndNamesThePageOnASecondLineInDarkMode() {
		let view = mount(bar(.paused, pageLabel: "Page 2 of 9"))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "paused", style: .dark)
	}

	func testFinishedOffersPlayBetweenTwoDimmedSkips() {
		let view = mount(bar(.finished))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "finished", style: .light)
	}

	func testFinishedOffersPlayBetweenTwoDimmedSkipsInDarkMode() {
		let view = mount(bar(.finished))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "finished", style: .dark)
	}

	func testAMissingVoiceShowsTheErrorBannerWithTryAgain() {
		let view = mount(bar(.noVoice(language: "Icelandic")))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "no-voice", style: .light)
	}

	func testAMissingVoiceShowsTheErrorBannerWithTryAgainInDarkMode() {
		let view = mount(bar(.noVoice(language: "Icelandic")))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "no-voice", style: .dark)
	}

	func testAStoppedVoiceShowsTheErrorBannerWithTryAgain() {
		let view = mount(bar(.stopped))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "stopped", style: .light)
	}

	func testAStoppedVoiceShowsTheErrorBannerWithTryAgainInDarkMode() {
		let view = mount(bar(.stopped))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "stopped", style: .dark)
	}

	func testTheLargestTextPutsTheButtonsOnARowUnderTheWords() {
		let view = mount(bar(.speaking).environment(\.dynamicTypeSize, .accessibility3))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "speaking-largest-text", style: .light)
	}

	func testTheLargestTextPutsTheButtonsOnARowUnderTheWordsInDarkMode() {
		let view = mount(bar(.speaking).environment(\.dynamicTypeSize, .accessibility3))

		assertHostIsNeutral()
		assertMatchesBaseline(view, checkpoint: "speaking-largest-text", style: .dark)
	}

	func testEveryCheckpointHasABaselineForEveryRuntimeAlreadyCovered() {
		let directory = CardCheckpoint.baselineDirectory(for: #filePath)
		let committed = Set(CardCheckpoint.committedNames(in: directory))
		let runtimes = CardCheckpoint.coveredRuntimes(in: directory)

		XCTAssertFalse(
			runtimes.isEmpty,
			"the snapshot directory holds no baselines at all; mint them with make test RECORD_SNAPSHOTS=1"
		)
		for runtime in runtimes {
			for checkpoint in Self.checkpoints {
				let name = CardCheckpoint.baselineName(checkpoint.name, checkpoint.style, runtime: runtime)
				XCTAssertTrue(
					committed.contains(name),
					"\(name) is missing while \(runtime) has other baselines; a runtime refreshed alone leaves the rest stale"
				)
			}
		}
	}

	private func bar(_ state: ListenState, pageLabel: String? = nil) -> ListenBar {
		ListenBar(
			presentation: ListenBarPresentation(state),
			pageLabel: pageLabel,
			onBack: {},
			onPlayOrPause: {},
			onForward: {},
			onClose: {}
		)
	}

	private func mount<Content: View>(_ content: Content) -> UIView {
		let host = UIHostingController(
			rootView: content
				.fixedSize(horizontal: false, vertical: true)
				.frame(width: Self.width)
				.background(Color.brandSurface)
				.tint(.brandAppTint)
		)
		let size = host.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
		let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: 1200))
		let root = UIViewController()
		window.rootViewController = root
		root.addChild(host)
		host.view.frame = CGRect(x: 0, y: 300, width: Self.width, height: ceil(size.height))
		root.view.addSubview(host.view)
		host.didMove(toParent: root)
		window.makeKeyAndVisible()
		window.layoutIfNeeded()
		mounted.append(window)
		return host.view
	}

	private var mounted: [UIWindow] = []
}

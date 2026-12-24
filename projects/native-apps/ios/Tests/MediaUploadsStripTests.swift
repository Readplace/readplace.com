import SwiftUI
import UIKit
import XCTest
@testable import Readplace

@MainActor
final class MediaUploadsStripTests: XCTestCase {
	private static let width = 390.0
	private static let megabyte = 1_048_576

	private var windows: [UIWindow] = []

	override func tearDown() async throws {
		windows.forEach { $0.isHidden = true }
		windows = []
	}

	private func upload(
		_ name: String = "Middlemarch.epub", fraction: Double? = nil, _ change: (inout MediaUploadJob) -> Void
	) -> MediaUpload {
		var job = MediaUploadJob(
			id: MediaUploadId(raw: name), accountEpoch: "", fileName: name, byteLength: 100 * Self.megabyte,
			createdAt: Date(timeIntervalSinceReferenceDate: 0)
		)
		change(&job)
		return MediaUpload(job: job, fraction: fraction)
	}

	private func assertRow(
		_ upload: MediaUpload, _ title: String, _ lines: [String], fraction: Double? = nil,
		_ controls: [MediaUploadRow.Control], line: UInt = #line
	) {
		let row = MediaUploadRow(upload)
		XCTAssertEqual(row.title, title, line: line)
		XCTAssertEqual(row.lines, lines, line: line)
		XCTAssertEqual(row.fraction, fraction, line: line)
		XCTAssertEqual(row.controls, controls, line: line)
	}

	func testEachJobShowsItsRow() {
		let name = "Middlemarch.epub"
		let quota = MediaUploadFailure(reason: .refused, detail: "Try again tomorrow.", canRetry: true)
		assertRow(
			upload { $0.move(to: .needsAttention(quota)) },
			"Couldn't upload Middlemarch.epub", ["Try again tomorrow."], [.tryAgain, .dismiss]
		)
		assertRow(
			upload { $0.confirmSentAt = Date(); $0.move(to: .needsAttention(MediaUploadFailure(reason: .tooLarge, detail: "200 MB"))) },
			"Couldn't upload Middlemarch.epub", ["That file is too large. The limit is 200 MB."], [.dismiss]
		)
		assertRow(upload { $0.move(to: .received) }, "Saving…", [name], [])
		assertRow(upload { $0.move(to: .sending); $0.confirmSentAt = Date() }, "Saving…", [name], [])
		assertRow(upload { _ in }, "Preparing…", [name], [])
		assertRow(upload { $0.move(to: .copied) }, "Waiting to upload", [name], [.cancel])
		assertRow(upload { $0.move(to: .sending); $0.nextTryAt = Date() }, "Waiting to upload", [name], [.cancel])
		assertRow(
			upload(fraction: 0.42) { $0.move(to: .sending) },
			"Uploading Middlemarch.epub", ["42% complete", "42 MB of 100 MB"], fraction: 0.42, [.cancel]
		)
		assertRow(upload { $0.move(to: .sending) }, "Uploading Middlemarch.epub", [], [.cancel])
		XCTAssertEqual(MediaUploadRow.Control.allCases.map(\.title), ["Try again", "Dismiss", "Cancel upload"])
	}

	func testEachButtonReachesItsUpload() async throws {
		defer { StubURLProtocol.reset() }
		let bench = MediaUploadBench()
		let resume = bench.makeResume()
		let quota = MediaUploadFailure(reason: .refused, detail: "Try again tomorrow.", canRetry: true)
		let again = try bench.stagedJob(.needsAttention(quota))
		let dismissed = try bench.job { $0.move(to: .needsAttention(MediaUploadFailure(reason: .empty))) }
		let cancelled = try bench.job()
		for claim in [again, dismissed, cancelled] { try bench.store.release(claim) }

		resume.answer(.dismiss, on: dismissed.id)
		resume.answer(.cancel, on: cancelled.id)
		XCTAssertEqual(bench.store.loadAll().map(\.id), [again.id])
		resume.answer(.tryAgain, on: again.id)

		await waitUntil("the file is saved") { resume.savedCount == 1 }
		XCTAssertEqual(bench.store.loadAll(), [])
	}

	func testEachControlNamesItsUpload() {
		var taps: [(MediaUploadRow.Control, MediaUploadId)] = []
		let lecture = upload("Lecture.mp3") { $0.move(to: .copied) }
		let strip = MediaUploadsStrip(uploads: [lecture], onTap: { taps.append(($0, $1)) })

		strip.action(.cancel, on: lecture)()

		XCTAssertEqual(taps.map(\.0), [.cancel])
		XCTAssertEqual(taps.map(\.1), [lecture.id])
	}

	func testTheStripMatchesItsPictures() {
		for style in [UIUserInterfaceStyle.light, .dark] {
			let overEmpty = mount(VStack(spacing: 0) { ReadingListEmptyState(isOffline: false); strip })
			assertHostIsNeutral()
			assertMatchesBaseline(overEmpty, checkpoint: "uploads-over-empty-list", style: style)

			let overFull = mount(VStack(spacing: 0) { rows; strip })
			assertMatchesBaseline(overFull, checkpoint: "uploads-over-full-list", style: style)
		}
	}

	private var strip: MediaUploadsStrip {
		MediaUploadsStrip(
			uploads: [
				upload("Middlemarch.epub", fraction: 0.42) { $0.move(to: .sending) },
				upload("Lecture.mp3") {
					$0.move(to: .needsAttention(MediaUploadFailure(reason: .refused, detail: "You've used today's transcript allowance. Try again tomorrow.", canRetry: true)))
				},
			],
			onTap: { _, _ in }
		)
	}

	private var rows: some View {
		let articles = ["A long read about tides", "Notes on slow software", "Why maps lie"].enumerated().map { index, title in
			Article(
				id: "a\(index)", url: "https://example.com/\(index)", title: title, siteName: "Example",
				excerpt: "An excerpt long enough to wrap onto a second line in the row so the layout shows its real height.",
				imageURL: nil, readTimeLabel: "~6 min read", isRead: false, savedAt: nil, contentVersion: "v1",
				contentState: nil, actions: [], links: [], readHref: "/queue/\(index)/view", processing: nil, notice: nil
			)
		}
		return VStack(spacing: 0) {
			ForEach(articles) { article in
				ArticleRow(
					article: article, edge: ListingPanelEdge(of: article, in: articles), isAvailableOffline: false,
					processingReceivedAt: nil, isOffline: false, openSourceEmail: { _ in }
				)
			}
		}
		.padding(.horizontal, 16)
		.padding(.vertical, 12)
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
		host.view.frame = CGRect(x: 0, y: 200, width: Self.width, height: ceil(size.height))
		root.view.addSubview(host.view)
		host.didMove(toParent: root)
		window.makeKeyAndVisible()
		window.layoutIfNeeded()
		windows.append(window)
		return host.view
	}
}

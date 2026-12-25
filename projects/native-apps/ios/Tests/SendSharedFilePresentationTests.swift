import XCTest
@testable import Readplace

final class SendSharedFilePresentationTests: XCTestCase {
	private let megabyte = 1_048_576

	private struct Row: Equatable {
		let title: String
		let captions: [String]
		let activity: SendSharedFilePresentation.Activity
		let canCancel: Bool
		let canClose: Bool
		let staysUntilClosed: Bool
		let announcement: String?
	}

	private func row(_ state: SendSharedFileState) -> Row? {
		SendSharedFilePresentation(state).map {
			Row(
				title: $0.title, captions: $0.captions, activity: $0.activity, canCancel: $0.canCancel,
				canClose: $0.canClose, staysUntilClosed: $0.staysUntilClosed, announcement: $0.announcement
			)
		}
	}

	private func ending(
		_ title: String, _ captions: [String], _ symbol: String, _ tone: ShareStatusTone, stays: Bool = true, announces: String
	) -> Row {
		Row(
			title: title, captions: captions, activity: .symbol(symbol, tone), canCancel: false, canClose: true,
			staysUntilClosed: stays, announcement: announces
		)
	}

	func testEachStateShowsItsRow() {
		let name = "Middlemarch.epub"
		XCTAssertEqual(row(.preparing(name: nil, fraction: nil)), Row(
			title: "Preparing…", captions: [], activity: .spinner, canCancel: true, canClose: false,
			staysUntilClosed: true, announcement: nil
		))
		XCTAssertEqual(row(.preparing(name: name, fraction: nil))?.captions, [name])
		XCTAssertEqual(row(.preparing(name: nil, fraction: 0.5))?.activity, .bar(0.5, spoken: "50% complete"))
		XCTAssertEqual(row(.preparing(name: nil, fraction: 0))?.activity, .spinner)
		XCTAssertEqual(row(.preparing(name: nil, fraction: 1))?.activity, .spinner)
		XCTAssertEqual(row(.uploading(name: name, sent: 42 * megabyte, total: 100 * megabyte)), Row(
			title: "Uploading Middlemarch.epub",
			captions: ["42% complete", "42 MB of 100 MB", "You can close this card. The upload keeps going."],
			activity: .bar(0.42, spoken: "42% complete"), canCancel: true, canClose: true,
			staysUntilClosed: true, announcement: nil
		))
		XCTAssertEqual(row(.uploading(name: name, sent: 999, total: 1000))?.captions.first, "99% complete")
		XCTAssertEqual(row(.confirming(name: name)), Row(
			title: "Saving…", captions: [name], activity: .spinner, canCancel: false, canClose: true,
			staysUntilClosed: true, announcement: nil
		))
		XCTAssertEqual(row(.saved(name: name)), ending(
			"Saved to Readplace", [name], "checkmark.circle.fill", .success, stays: false,
			announces: "Saved to Readplace\nMiddlemarch.epub"
		))
		XCTAssertEqual(row(.uploaded(name: name)), ending(
			"Uploaded", ["Open Readplace to finish saving it."], "checkmark.circle.fill", .success,
			announces: "Uploaded\nOpen Readplace to finish saving it."
		))
		XCTAssertEqual(row(.waiting(name: name)), ending(
			"Waiting to upload", ["Open Readplace to finish saving it."], "exclamationmark.triangle.fill", .warning,
			announces: "Waiting to upload\nOpen Readplace to finish saving it."
		))
		XCTAssertEqual(row(.failed(name: name, reason: .unsupportedType, detail: "Book: EPUB.\nVideo: MP4.")), ending(
			"Couldn't upload Middlemarch.epub", ["That file type isn't supported.", "Book: EPUB.\nVideo: MP4."],
			"exclamationmark.triangle.fill", .error,
			announces: "Couldn't upload Middlemarch.epub\nThat file type isn't supported.\nBook: EPUB.\nVideo: MP4."
		))
		XCTAssertEqual(row(.notSignedIn), ending(
			"Sign in to Readplace and share the file again.", [], "person.crop.circle.badge.exclamationmark", .error,
			announces: "Sign in to Readplace and share the file again."
		))
		let keychain = "Couldn't read your saved sign-in (Keychain error -25308). Reopen Readplace, then try sharing again."
		XCTAssertEqual(row(.storageUnavailable(-25308)), ending(
			keychain, [], "exclamationmark.triangle.fill", .error, announces: keychain
		))
		XCTAssertEqual(row(.cancelled), nil)
	}

	func testEachReasonShowsItsLines() {
		let shown: [(MediaUploadFailureReason, String?, [String])] = [
			(.refused, "Verify your email.", ["Verify your email."]),
			(.refused, nil, ["Readplace didn't accept this file."]),
			(.unsupportedType, "Book: EPUB.", ["That file type isn't supported.", "Book: EPUB."]),
			(.tooLarge, "200 MB", ["That file is too large. The limit is 200 MB."]),
			(.tooLong, "20 minutes left today", [
				"This file is longer than your daily transcript allowance. Split it into shorter parts and share them one at a time.",
				"20 minutes left today",
			]),
			(.empty, nil, ["This file is empty, so there's nothing to save."]),
			(.noSpace, nil, ["There isn't enough free space to upload this file. Free up some space, then share it again."]),
			(.fileUnreadable, nil, ["Readplace couldn't open this file. Share it again from the app it's in."]),
			(.noUploadLink, nil, ["Readplace isn't taking file uploads right now. Share the file again later."]),
			(.shareAgain, nil, ["Readplace couldn't finish this upload. Share the file again."]),
			(.signInAgain, nil, ["Your session expired. Sign in to Readplace and share the file again."]),
			(.mayAlreadyBeSaved, nil, [
				"Readplace couldn't confirm this upload. The file may already be in your readlist, so check there before you share it again.",
			]),
		]
		for (reason, detail, lines) in shown {
			XCTAssertEqual(failureLines(reason: reason, detail: detail), lines, reason.rawValue)
		}
		XCTAssertEqual(Set(shown.map(\.0)), Set(MediaUploadFailureReason.allCases))
	}

	func testAFailureWithNoNameStartsWithTheReason() {
		let status = row(.failed(name: nil, reason: .tooLong, detail: "20 minutes left today"))

		XCTAssertEqual(
			status?.title,
			"This file is longer than your daily transcript allowance. Split it into shorter parts and share them one at a time."
		)
		XCTAssertEqual(status?.captions, ["20 minutes left today"])
	}
}

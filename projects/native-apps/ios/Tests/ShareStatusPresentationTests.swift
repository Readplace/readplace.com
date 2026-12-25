import Security
import XCTest
@testable import Readplace

final class ShareStatusPresentationTests: XCTestCase {
	private func present(_ outcome: SaveSharedOutcome) -> ShareStatusPresentation {
		ShareStatusPresentation(outcome: outcome)
	}

	private func message(type: String, body: String = "x") -> ServerMessage {
		ServerMessage(type: type, content: ServerMessage.Content(type: "text/html", body: body))
	}

	func testSavedIsSuccess() {
		// The no-readlist outcome: there is no content waiting on the app, so the card
		// has nothing to add under the title.
		let status = present(.saved([]))
		XCTAssertEqual(status.message, "Saved")
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.symbol, "checkmark.circle.fill")
		XCTAssertEqual(status.tone, .success)
	}

	func testSavedSpeaksTheServersConfirmationInTheFootnote() {
		let status = present(.saved([
			message(type: "success", body: "Article saved"),
			message(type: "success", body: "Saved to your reading list"),
		]))
		XCTAssertEqual(status.message, "Saved", "the title stays one word however much the server says")
		XCTAssertEqual(status.subtitle, "Article saved\nSaved to your reading list")
		XCTAssertEqual(status.tone, .success)
	}

	func testSavedAwaitingUploadReadsTheSameAsAnySave() {
		let status = present(.savedAwaitingUpload([]))
		XCTAssertEqual(status.message, "Saved")
		XCTAssertNil(status.subtitle, "the reader is told the link is saved; the upload behind it is not their errand")
		XCTAssertEqual(status.symbol, "checkmark.circle.fill")
		XCTAssertEqual(status.tone, .success)
	}

	func testSavedAwaitingUploadKeepsTheServersConfirmationInTheFootnote() {
		let status = present(.savedAwaitingUpload([
			message(type: "success", body: "Article saved"),
			message(type: "success", body: "Saved to your reading list"),
		]))
		XCTAssertEqual(status.message, "Saved")
		XCTAssertEqual(
			status.subtitle, "Article saved\nSaved to your reading list",
			"what the server chose to say stays, under a title short enough to read at a glance"
		)
	}

	func testSavedNamesTheReadlistTheServerFiledTheLinkInto() {
		let status = present(.saved([
			message(type: "success", body: "Article saved"),
			message(type: "success", body: "Saved to &#x27;Work&#x27;"),
		]))
		XCTAssertEqual(
			status.subtitle, "Article saved\nSaved to 'Work'",
			"the server escapes the reader's own label on the wire, so the card must show the apostrophe it typed"
		)
	}

	func testSavedConfirmationIsShownAsTextNeverMarkup() {
		let status = present(.saved([
			message(type: "success", body: "<strong>Article</strong> saved"),
		]))
		XCTAssertEqual(status.subtitle, "Article saved")
	}

	func testNotLoggedInIsWarning() {
		let status = present(.notLoggedIn)
		XCTAssertEqual(status.message, "Open Readplace and sign in first.")
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.symbol, "person.crop.circle.badge.exclamationmark")
		XCTAssertEqual(status.tone, .warning)
	}

	func testStorageUnavailableIsErrorAndNamesTheStatus() {
		let status = present(.storageUnavailable(errSecMissingEntitlement))
		XCTAssertTrue(
			status.message.contains("\(errSecMissingEntitlement)"),
			"the message must name the OSStatus so the user can report it"
		)
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.symbol, "exclamationmark.triangle.fill")
		XCTAssertEqual(status.tone, .error)
	}

	func testNoLinkIsWarning() {
		let status = present(.noLink)
		XCTAssertEqual(status.message, "No link found to save.")
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.symbol, "link")
		XCTAssertEqual(status.tone, .warning)
	}

	func testAPdfWithNoLinkSaysWhatToDo() {
		let status = present(.pdfNeedsLink)
		XCTAssertEqual(status.message, "Readplace can't save a PDF without its web link.")
		XCTAssertEqual(status.subtitle, "Open the PDF in your browser and share it from there.")
		XCTAssertEqual(status.symbol, "doc")
		XCTAssertEqual(status.tone, .warning)
	}

	func testNoSaveActionIsError() {
		let status = present(.noSaveAction)
		XCTAssertEqual(status.message, "The server offered no save action.")
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.tone, .error)
	}

	func testRefusedJoinsMessagesAndIsWarningWhenNoneAreErrors() {
		let status = present(.refused([message(type: "warning", body: "one"), message(type: "warning", body: "two")]))
		XCTAssertEqual(status.message, "one\ntwo")
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.symbol, "lock.fill")
		XCTAssertEqual(status.tone, .warning)
	}

	func testRefusedIsErrorWhenAnyMessageIsAnError() {
		let status = present(.refused([message(type: "warning"), message(type: "error")]))
		XCTAssertEqual(status.tone, .error)
	}

	func testRefusedFallsBackToItsOwnWordsWhenNoServerMessageIsRenderable() {
		let status = present(.refused([]))
		XCTAssertEqual(status.message, "Couldn't save this link.")
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.symbol, "lock.fill")
		XCTAssertEqual(status.tone, .warning)
	}

	func testFailedCarriesTheServerMessageAsError() {
		let status = present(.failed("Something broke"))
		XCTAssertEqual(status.message, "Something broke")
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.symbol, "exclamationmark.triangle.fill")
		XCTAssertEqual(status.tone, .error)
	}

	func testTheDailySaveLimitSaysTheLimitIsReachedAsAWarning() {
		let status = present(.dailySaveLimitReached("You've reached today's limit for new saves. Links you already saved still open."))
		XCTAssertEqual(status.message, "You've reached today's limit for new saves. Links you already saved still open.")
		XCTAssertNil(status.subtitle)
		XCTAssertEqual(status.symbol, "lock.fill")
		XCTAssertEqual(status.tone, .warning)
	}

	func testAWarningIconUsesTheWarningIconInk() {
		XCTAssertEqual(ShareStatusTone.warning.iconTint, .brandWarningText)
	}

	func testSuccessAndErrorIconsKeepTheirMarks() {
		XCTAssertEqual(ShareStatusTone.success.iconTint, .brandSuccess)
		XCTAssertEqual(ShareStatusTone.error.iconTint, .brandError)
	}
}

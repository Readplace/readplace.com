import XCTest
@testable import Readplace

final class ListenBarPresentationTests: XCTestCase {
	func testPreparingAndSpeakingOfferAPauseAndTheSkips() {
		XCTAssertEqual(ListenBarPresentation(.preparing), .controls(words: "Preparing…", middle: .pause, canSkip: true))
		XCTAssertEqual(ListenBarPresentation(.speaking), .controls(words: "Reading aloud", middle: .pause, canSkip: true))
	}

	func testPausedOffersPlayAndTheSkips() {
		XCTAssertEqual(ListenBarPresentation(.paused), .controls(words: "Paused", middle: .play, canSkip: true))
	}

	func testFinishedOffersToListenAgainWithoutTheSkips() {
		XCTAssertEqual(ListenBarPresentation(.finished), .controls(words: "Finished", middle: .again, canSkip: false))
	}

	func testTheMiddleButtonIsNamedForWhatItDoes() {
		XCTAssertEqual(ListenBarPresentation.Middle.pause.label, "Pause")
		XCTAssertEqual(ListenBarPresentation.Middle.play.label, "Play")
		XCTAssertEqual(ListenBarPresentation.Middle.again.label, "Listen again")
	}

	func testAMissingVoiceNamesItsLanguage() {
		XCTAssertEqual(
			ListenBarPresentation(.noVoice(language: "Icelandic")),
			.failure(words: "No Icelandic voice on this device. Add one in its settings, then try again.")
		)
	}

	func testAStoppedVoiceIsAFailure() {
		XCTAssertEqual(ListenBarPresentation(.stopped), .failure(words: "The voice stopped."))
	}

	func testTheWordsAreThoseOfTheControlsOrOfTheFailure() {
		XCTAssertEqual(ListenBarPresentation(.finished).words, "Finished")
		XCTAssertEqual(ListenBarPresentation(.stopped).words, "The voice stopped.")
	}
}

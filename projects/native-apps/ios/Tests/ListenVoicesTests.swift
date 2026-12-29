import XCTest
@testable import Readplace

final class ListenVoicesTests: XCTestCase {
	private func makeVoices(
		guess: ListenGuess? = nil,
		phone: String = "en-AU",
		installed: [ListenInstalledVoice] = [],
		standardVoice: @escaping (String) -> String? = { "standard \($0)" }
	) -> ListenVoices {
		ListenVoices(guess: { _ in guess }, phoneLanguage: { phone }, installed: { installed }, standardVoice: standardVoice)
	}

	private func choice(_ voices: ListenVoices) -> ListenVoiceChoice {
		voices.choose(blocks: ["Title", "Body"])
	}

	private func sample(of blocks: [String]) -> [String] {
		var samples: [String] = []
		let voices = ListenVoices(
			guess: { sample in
				samples.append(sample)
				return nil
			},
			phoneLanguage: { "en-AU" },
			installed: { [] },
			standardVoice: { $0 }
		)
		_ = voices.choose(blocks: blocks)
		return samples
	}

	func testAGuessUnderHalfConfidenceTakesThePhonesLanguage() {
		XCTAssertEqual(choice(makeVoices(guess: ListenGuess(language: "de", confidence: 0.49))), .voice(id: "standard en-AU"))
	}

	func testAGuessAtHalfConfidenceIsTaken() {
		XCTAssertEqual(choice(makeVoices(guess: ListenGuess(language: "de", confidence: 0.5))), .voice(id: "standard de"))
	}

	func testNoGuessTakesThePhonesLanguage() {
		XCTAssertEqual(choice(makeVoices()), .voice(id: "standard en-AU"))
	}

	func testTheTitleIsNotPartOfTheSample() {
		XCTAssertEqual(sample(of: ["Title", "First", "Second"]), ["First\nSecond"])
	}

	func testTextPastTwoThousandCharactersIsNotPartOfTheSample() {
		let long = String(repeating: "a", count: 1_999)
		XCTAssertEqual(sample(of: ["Title", long + "bc", "Second"]), [long + "b"])
	}

	func testAPremiumVoiceBeatsAnEnhancedOne() {
		let voices = makeVoices(installed: [
			ListenInstalledVoice(id: "a", language: "en-AU", quality: .enhanced),
			ListenInstalledVoice(id: "b", language: "en-GB", quality: .premium),
		])
		XCTAssertEqual(choice(voices), .voice(id: "b"))
	}

	func testThePhonesRegionBreaksATieInQuality() {
		let voices = makeVoices(installed: [
			ListenInstalledVoice(id: "a", language: "en-GB", quality: .enhanced),
			ListenInstalledVoice(id: "b", language: "en-AU", quality: .enhanced),
		])
		XCTAssertEqual(choice(voices), .voice(id: "b"))
	}

	func testTheIdBreaksATieInRegion() {
		let voices = makeVoices(installed: [
			ListenInstalledVoice(id: "b", language: "en-AU", quality: .premium),
			ListenInstalledVoice(id: "a", language: "en-AU", quality: .premium),
		])
		XCTAssertEqual(choice(voices), .voice(id: "a"))
	}

	func testAStandardInstalledVoiceIsNotChosenFromTheList() {
		let voices = makeVoices(installed: [ListenInstalledVoice(id: "a", language: "en-AU", quality: .standard)])
		XCTAssertEqual(choice(voices), .voice(id: "standard en-AU"))
	}

	func testAVoiceOfAnotherLanguageOrScriptIsNotChosen() {
		let voices = makeVoices(
			guess: ListenGuess(language: "zh-Hant", confidence: 0.9),
			installed: [
				ListenInstalledVoice(id: "a", language: "zh-CN", quality: .premium),
				ListenInstalledVoice(id: "b", language: "en-AU", quality: .premium),
				ListenInstalledVoice(id: "c", language: "zh-TW", quality: .enhanced),
			]
		)
		XCTAssertEqual(choice(voices), .voice(id: "c"))
	}

	func testTraditionalChineseAsksForTheTaiwaneseVoice() {
		XCTAssertEqual(choice(makeVoices(guess: ListenGuess(language: "zh-Hant", confidence: 0.9))), .voice(id: "standard zh-TW"))
	}

	func testTraditionalChineseOnAHongKongPhoneAsksForThePhonesOwnTag() {
		let voices = makeVoices(guess: ListenGuess(language: "zh-Hant", confidence: 0.9), phone: "zh-Hant-HK")
		XCTAssertEqual(choice(voices), .voice(id: "standard zh-Hant-HK"))
	}

	func testAnEnglishArticleOnAnAustralianPhoneAsksForThePhonesOwnTag() {
		XCTAssertEqual(choice(makeVoices(guess: ListenGuess(language: "en", confidence: 0.9))), .voice(id: "standard en-AU"))
	}

	func testAGermanArticleOnAnEnglishPhoneAsksForGerman() {
		XCTAssertEqual(choice(makeVoices(guess: ListenGuess(language: "de", confidence: 0.9))), .voice(id: "standard de"))
	}

	func testNoVoiceNamesTheMissingLanguageInTheAppsLanguage() {
		let voices = makeVoices(guess: ListenGuess(language: "is", confidence: 0.9), phone: "de-DE", standardVoice: { _ in nil })
		XCTAssertEqual(choice(voices), .missing(language: "Icelandic"))
	}

	func testALanguageWithoutANameIsShownByItsTag() {
		let voices = makeVoices(guess: ListenGuess(language: "qaa", confidence: 0.9), standardVoice: { _ in nil })
		XCTAssertEqual(choice(voices), .missing(language: "qaa"))
	}
}

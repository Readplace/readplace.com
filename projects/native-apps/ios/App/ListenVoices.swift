import Foundation

struct ListenGuess: Equatable {
	let language: String
	let confidence: Double
}

struct ListenInstalledVoice: Equatable {
	enum Quality {
		case standard
		case enhanced
		case premium
	}

	let id: String
	let language: String
	let quality: Quality
}

enum ListenVoiceChoice: Equatable {
	case voice(id: String)
	case missing(language: String)
}

struct ListenVoices {
	let guess: (String) -> ListenGuess?
	let phoneLanguage: () -> String
	let installed: () -> [ListenInstalledVoice]
	let standardVoice: (String) -> String?

	private static let sampleLength = 2_000
	private static let leastConfidence = 0.5

	func choose(blocks: [String]) -> ListenVoiceChoice {
		let phone = phoneLanguage()
		let wanted = articleLanguage(of: blocks) ?? phone
		if let id = bestInstalled(for: wanted, phone: phone) ?? standardVoice(standardTag(for: wanted, phone: phone)) {
			return .voice(id: id)
		}
		return .missing(language: nameInAppLanguage(of: wanted))
	}

	private func articleLanguage(of blocks: [String]) -> String? {
		let sample = String(blocks.dropFirst().joined(separator: "\n").prefix(Self.sampleLength))
		return guess(sample).flatMap { $0.confidence < Self.leastConfidence ? nil : $0.language }
	}

	private func bestInstalled(for wanted: String, phone: String) -> String? {
		let region = Locale.Language(identifier: phone).region
		func rank(_ voice: ListenInstalledVoice) -> (Int, Int, String) {
			(
				voice.quality == .premium ? 0 : 1,
				Locale.Language(identifier: voice.language).region == region ? 0 : 1,
				voice.id
			)
		}
		return installed()
			.filter { $0.quality != .standard && sharesLanguageAndScript($0.language, wanted) }
			.min { rank($0) < rank($1) }?
			.id
	}

	private func standardTag(for wanted: String, phone: String) -> String {
		if sharesLanguageAndScript(phone, wanted) { return phone }
		return sharesLanguageAndScript(wanted, "zh-Hant") ? "zh-TW" : wanted
	}

	private func sharesLanguageAndScript(_ one: String, _ other: String) -> Bool {
		let (one, other) = (maximal(one), maximal(other))
		return one.languageCode == other.languageCode && one.script == other.script
	}

	private func maximal(_ tag: String) -> Locale.Language {
		Locale.Language(identifier: Locale.Language(identifier: tag).maximalIdentifier)
	}

	private func nameInAppLanguage(of tag: String) -> String {
		let app = Locale(identifier: Bundle.main.preferredLocalizations[0])
		return app.localizedString(forLanguageCode: tag) ?? tag
	}
}

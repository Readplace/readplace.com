import Foundation

enum ListenBarPresentation: Equatable {
	enum Middle {
		case pause
		case play
		case again

		var label: String {
			switch self {
			case .pause: return CatalogText.listenPause.text
			case .play: return CatalogText.listenPlay.text
			case .again: return CatalogText.listenAgain.text
			}
		}
	}

	case controls(words: String, middle: Middle, canSkip: Bool)
	case failure(words: String)

	init(_ state: ListenState) {
		switch state {
		case .preparing:
			self = .controls(words: CatalogText.listenPreparing.text, middle: .pause, canSkip: true)
		case .speaking:
			self = .controls(words: CatalogText.listenSpeaking.text, middle: .pause, canSkip: true)
		case .paused:
			self = .controls(words: CatalogText.listenPaused.text, middle: .play, canSkip: true)
		case .finished:
			self = .controls(words: CatalogText.listenFinished.text, middle: .again, canSkip: false)
		case .noVoice(let language):
			self = .failure(words: CatalogFormat.listenNoVoice(language: language))
		case .stopped:
			self = .failure(words: CatalogText.listenStopped.text)
		}
	}

	var words: String {
		switch self {
		case .controls(let words, _, _), .failure(let words):
			return words
		}
	}
}

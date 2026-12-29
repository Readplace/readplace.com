import Combine
import Foundation

struct ListenArticle: Equatable {
	let articleId: String
	let title: String
	let siteName: String
	let pageLabel: String?
	let start: Int
	let blocks: [String]

	fileprivate func isSameText(as other: ListenArticle) -> Bool {
		articleId == other.articleId
			&& pageLabel == other.pageLabel
			&& blocks.prefix(2) == other.blocks.prefix(2)
	}
}

enum ListenState: Equatable {
	case preparing
	case speaking
	case paused
	case finished
	case noVoice(language: String)
	case stopped
}

struct ListenUtterance: Equatable {
	let text: String
	let voiceId: String
	let run: Int
}

struct ListenVoice {
	let speak: (ListenUtterance) -> Void
	let pause: () -> Void
	let resume: () -> Void
	let stop: () -> Void
}

@MainActor
final class ListenModel: ObservableObject {
	private enum Heard {
		case nothing
		case since(Date)
		case held(TimeInterval)
	}

	@Published private(set) var article: ListenArticle?
	@Published private(set) var state: ListenState = .preparing

	private static let repeatsFrom: TimeInterval = 3

	private let voice: ListenVoice
	private let voices: ListenVoices
	private let now: () -> Date
	private let announce: (String) -> Void
	private var block = 0
	private var voiceId = ""
	private var run = 0
	private var heard = Heard.nothing
	private var isPausedByInterruption = false

	init(
		voice: ListenVoice,
		voices: ListenVoices,
		now: @escaping () -> Date,
		announce: @escaping (String) -> Void
	) {
		self.voice = voice
		self.voices = voices
		self.now = now
		self.announce = announce
	}

	func listen(to next: ListenArticle) {
		guard let article, article.isSameText(as: next) else { return open(next) }
		switch state {
		case .preparing, .speaking: break
		case .paused, .stopped: play()
		case .finished, .noVoice: open(next)
		}
	}

	func play() {
		guard let article else { return }
		switch state {
		case .preparing, .speaking: break
		case .paused: resume(article)
		case .stopped, .noVoice: begin(article, at: block)
		case .finished: begin(article, at: 0)
		}
	}

	func pause() {
		guard article != nil, isSounding else { return }
		if case .since(let start) = heard {
			heard = .held(now().timeIntervalSince(start))
			voice.pause()
		} else {
			silence()
		}
		state = .paused
	}

	func forward() {
		move { block + 1 }
	}

	func back() {
		move { heardSeconds < Self.repeatsFrom ? max(block - 1, 0) : block }
	}

	func started(run: Int) {
		guard run == self.run, isSounding else { return }
		heard = .since(now())
		if state == .preparing {
			state = .speaking
		}
	}

	func finished(run: Int) {
		guard run == self.run else { return }
		forward()
	}

	func failed(run: Int) {
		guard run == self.run, isActive else { return }
		conclude(.stopped)
	}

	func interrupted() {
		guard isSounding else { return }
		pause()
		isPausedByInterruption = true
	}

	func interruptionEnded() {
		guard isPausedByInterruption, state == .paused else { return }
		play()
	}

	func close() {
		silence()
		article = nil
	}

	private var isSounding: Bool {
		state == .preparing || state == .speaking
	}

	private var isActive: Bool {
		isSounding || state == .paused
	}

	private var heardSeconds: TimeInterval {
		switch heard {
		case .nothing: return 0
		case .since(let start): return now().timeIntervalSince(start)
		case .held(let seconds): return seconds
		}
	}

	private func open(_ next: ListenArticle) {
		article = next
		begin(next, at: next.start)
	}

	private func begin(_ article: ListenArticle, at start: Int) {
		isPausedByInterruption = false
		block = start
		switch voices.choose(blocks: article.blocks) {
		case .voice(let id):
			voiceId = id
			state = .preparing
			speak(article.blocks[start])
		case .missing(let language):
			silence()
			conclude(.noVoice(language: language))
		}
	}

	private func resume(_ article: ListenArticle) {
		guard case .held(let seconds) = heard else { return begin(article, at: block) }
		isPausedByInterruption = false
		heard = .since(now().addingTimeInterval(-seconds))
		state = .speaking
		voice.resume()
	}

	private func move(to target: () -> Int) {
		guard let article, isActive else { return }
		let next = target()
		guard next < article.blocks.count else {
			silence()
			return conclude(.finished)
		}
		block = next
		if state == .paused {
			silence()
		} else {
			speak(article.blocks[next])
		}
	}

	private func speak(_ text: String) {
		run += 1
		heard = .nothing
		voice.speak(ListenUtterance(text: text, voiceId: voiceId, run: run))
	}

	private func silence() {
		run += 1
		heard = .nothing
		voice.stop()
	}

	private func conclude(_ outcome: ListenState) {
		state = outcome
		announce(ListenBarPresentation(outcome).words)
	}
}

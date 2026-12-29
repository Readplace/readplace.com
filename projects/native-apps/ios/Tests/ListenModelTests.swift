import Combine
import XCTest
@testable import Readplace

@MainActor
final class ListenModelTests: XCTestCase {
	private enum Call: Equatable {
		case speak(String, voiceId: String, run: Int)
		case pause
		case resume
		case stop
	}

	@MainActor
	private final class Session {
		var calls: [Call] = []
		var announced: [String] = []
		var clock = Date(timeIntervalSinceReferenceDate: 0)
		var voiceId: String? = "karen"
		var guessedFrom: [String] = []
		var onResume: () -> Void = {}

		private(set) lazy var model = ListenModel(
			voice: ListenVoice(
				speak: { self.calls.append(.speak($0.text, voiceId: $0.voiceId, run: $0.run)) },
				pause: { self.calls.append(.pause) },
				resume: {
					self.calls.append(.resume)
					self.onResume()
				},
				stop: { self.calls.append(.stop) }
			),
			voices: ListenVoices(
				guess: {
					self.guessedFrom.append($0)
					return ListenGuess(language: "is", confidence: 1)
				},
				phoneLanguage: { "en-AU" },
				installed: { [] },
				standardVoice: { _ in self.voiceId }
			),
			now: { self.clock },
			announce: { self.announced.append($0) }
		)

		func wait(_ seconds: TimeInterval) {
			clock += seconds
		}

		func callsDuring(_ step: () -> Void) -> [Call] {
			calls = []
			step()
			return calls
		}

		func statesDuring(_ step: () -> Void) -> [ListenState] {
			var states: [ListenState] = []
			let watching = model.$state.dropFirst().sink { states.append($0) }
			step()
			watching.cancel()
			return states
		}
	}

	private func article(
		id: String = "a1",
		title: String = "Title",
		pageLabel: String? = nil,
		start: Int = 0,
		blocks: [String] = ["Title", "One", "Two", "Three"]
	) -> ListenArticle {
		ListenArticle(articleId: id, title: title, siteName: "example.com", pageLabel: pageLabel, start: start, blocks: blocks)
	}

	private func preparing(at start: Int = 0) -> Session {
		let session = Session()
		session.model.listen(to: article(start: start))
		return session
	}

	private func speaking(at start: Int = 0) -> Session {
		let session = preparing(at: start)
		session.model.started(run: 1)
		return session
	}

	private func paused(at start: Int = 0) -> Session {
		let session = speaking(at: start)
		session.model.pause()
		return session
	}

	private func pausedUnheard(at start: Int = 0) -> Session {
		let session = preparing(at: start)
		session.model.pause()
		return session
	}

	private func finished() -> Session {
		let session = speaking(at: 3)
		session.model.forward()
		return session
	}

	private func stopped(at start: Int = 0) -> Session {
		let session = speaking(at: start)
		session.model.failed(run: 1)
		return session
	}

	private func voiceless(at start: Int = 0) -> Session {
		let session = Session()
		session.voiceId = nil
		session.model.listen(to: article(start: start))
		return session
	}

	func testNothingIsOpenAtFirst() {
		let session = Session()
		XCTAssertNil(session.model.article)
		XCTAssertEqual(session.model.state, .preparing)
		XCTAssertEqual(session.calls, [])
	}

	func testListeningBeginsAtTheArticlesStart() {
		let session = preparing(at: 2)
		XCTAssertEqual(session.model.article, article(start: 2))
		XCTAssertEqual(session.model.state, .preparing)
		XCTAssertEqual(session.calls, [.speak("Two", voiceId: "karen", run: 1)])
	}

	func testTheVoiceIsChosenFromTheArticlesText() {
		XCTAssertEqual(preparing().guessedFrom, ["One\nTwo\nThree"])
	}

	func testAnotherArticleBeginsAtItsStart() {
		let session = speaking()
		let other = article(id: "a2", start: 1)
		XCTAssertEqual(session.callsDuring { session.model.listen(to: other) }, [.speak("One", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.article, other)
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testAnotherPageOfTheArticleBeginsAtItsStart() {
		let session = speaking()
		let other = article(pageLabel: "Page 2 of 9", start: 1)
		XCTAssertEqual(session.callsDuring { session.model.listen(to: other) }, [.speak("One", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.article, other)
	}

	func testAnotherFirstBlockBeginsAgainWhileSpeaking() {
		let session = speaking()
		let other = article(blocks: ["New title", "One", "Two"])
		XCTAssertEqual(session.callsDuring { session.model.listen(to: other) }, [.speak("New title", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.article, other)
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testAnotherSecondBlockBeginsAgainWhileSpeaking() {
		let session = speaking()
		let other = article(start: 1, blocks: ["Title", "Later", "Two"])
		XCTAssertEqual(session.callsDuring { session.model.listen(to: other) }, [.speak("Later", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.article, other)
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testAnotherSecondBlockBeginsAgainWhilePaused() {
		let session = paused()
		let other = article(start: 1, blocks: ["Title", "Later", "Two"])
		XCTAssertEqual(session.callsDuring { session.model.listen(to: other) }, [.speak("Later", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.article, other)
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testTheSameArticleWithBlocksAddedAtTheEndChangesNothingWhilePreparingOrSpeaking() {
		let longer = article(start: 2, blocks: ["Title", "One", "Two", "Three", "Four"])
		for (session, state) in [(preparing(), ListenState.preparing), (speaking(), .speaking)] {
			XCTAssertEqual(session.callsDuring { session.model.listen(to: longer) }, [])
			XCTAssertEqual(session.model.article, article())
			XCTAssertEqual(session.model.state, state)
		}
	}

	func testTheSameArticleResumesAPausedOneAndKeepsIt() {
		let session = paused()
		let longer = article(start: 2, blocks: ["Title", "One", "Two", "Three", "Four"])
		XCTAssertEqual(session.callsDuring { session.model.listen(to: longer) }, [.resume])
		XCTAssertEqual(session.model.article, article())
		XCTAssertEqual(session.model.state, .speaking)
	}

	func testTheSameArticleBeginsAStoppedOneAtItsBlockAndKeepsIt() {
		let session = stopped(at: 1)
		let longer = article(start: 2, blocks: ["Title", "One", "Two", "Three", "Four"])
		XCTAssertEqual(session.callsDuring { session.model.listen(to: longer) }, [.speak("One", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.article, article(start: 1))
	}

	func testTheSameArticleAfterTheEndBeginsWithTheNewOne() {
		let session = finished()
		let longer = article(start: 2, blocks: ["Title", "One", "Two", "Three", "Four"])
		XCTAssertEqual(session.callsDuring { session.model.listen(to: longer) }, [.speak("Two", voiceId: "karen", run: 3)])
		XCTAssertEqual(session.model.article, longer)
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testTheSameArticleAfterAMissingVoiceBeginsWithTheNewOne() {
		let session = voiceless()
		session.voiceId = "sigga"
		let longer = article(start: 2, blocks: ["Title", "One", "Two", "Three", "Four"])
		XCTAssertEqual(session.callsDuring { session.model.listen(to: longer) }, [.speak("Two", voiceId: "sigga", run: 2)])
		XCTAssertEqual(session.model.article, longer)
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testAMissingVoiceStopsAndNamesTheLanguage() {
		let session = speaking()
		session.voiceId = nil
		XCTAssertEqual(session.callsDuring { session.model.listen(to: article(id: "a2")) }, [.stop])
		XCTAssertEqual(session.model.state, .noVoice(language: "Icelandic"))
	}

	func testPlayResumesAHeardBlock() {
		let session = paused(at: 1)
		XCTAssertEqual(session.callsDuring(session.model.play), [.resume])
		XCTAssertEqual(session.model.state, .speaking)
	}

	func testAVoiceThatFailsWhileResumingStaysStopped() {
		let session = paused()
		session.onResume = { session.model.failed(run: 1) }
		XCTAssertEqual(session.callsDuring(session.model.play), [.resume])
		XCTAssertEqual(session.model.state, .stopped)
		XCTAssertEqual(session.announced, ["The voice stopped."])
	}

	func testPlayBeginsAtABlockPausedBeforeAnySound() {
		let session = pausedUnheard(at: 1)
		XCTAssertEqual(session.callsDuring(session.model.play), [.speak("One", voiceId: "karen", run: 3)])
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testPlayBeginsAtTheBlockWhereTheVoiceStopped() {
		let session = stopped(at: 2)
		XCTAssertEqual(session.callsDuring(session.model.play), [.speak("Two", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testPlayLooksForTheMissingVoiceAgain() {
		let session = voiceless(at: 2)
		session.voiceId = "sigga"
		XCTAssertEqual(session.callsDuring(session.model.play), [.speak("Two", voiceId: "sigga", run: 2)])
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testPlayAfterTheEndBeginsAtTheFirstBlock() {
		let session = finished()
		XCTAssertEqual(session.callsDuring(session.model.play), [.speak("Title", voiceId: "karen", run: 3)])
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testPlayChangesNothingWhilePreparingOrSpeaking() {
		for (session, state) in [(preparing(), ListenState.preparing), (speaking(), .speaking)] {
			XCTAssertEqual(session.callsDuring(session.model.play), [])
			XCTAssertEqual(session.model.state, state)
		}
	}

	func testPauseHoldsAHeardBlock() {
		let session = speaking()
		XCTAssertEqual(session.callsDuring(session.model.pause), [.pause])
		XCTAssertEqual(session.model.state, .paused)
	}

	func testPauseBeforeAnySoundStopsSoThatNothingStartsLater() {
		let session = preparing()
		XCTAssertEqual(session.callsDuring(session.model.pause), [.stop])
		XCTAssertEqual(session.model.state, .paused)
		XCTAssertEqual(session.callsDuring { session.model.started(run: 1) }, [])
		XCTAssertEqual(session.model.state, .paused)
	}

	func testPauseAfterASkipBeforeItsSoundStops() {
		let session = speaking()
		session.model.forward()
		XCTAssertEqual(session.callsDuring(session.model.pause), [.stop])
		XCTAssertEqual(session.model.state, .paused)
	}

	func testPauseChangesNothingWhenNothingIsBeingRead() {
		for (session, state) in [
			(paused(), ListenState.paused),
			(finished(), .finished),
			(stopped(), .stopped),
			(voiceless(), .noVoice(language: "Icelandic")),
		] {
			XCTAssertEqual(session.callsDuring(session.model.pause), [])
			XCTAssertEqual(session.model.state, state)
		}
	}

	func testForwardSpeaksTheNextBlockWithTheSameVoiceAndNoChangeOfState() {
		for (session, state) in [(preparing(), ListenState.preparing), (speaking(), .speaking)] {
			session.voiceId = "sigga"
			var states: [ListenState] = []
			let calls = session.callsDuring { states = session.statesDuring(session.model.forward) }
			XCTAssertEqual(calls, [.speak("One", voiceId: "karen", run: 2)])
			XCTAssertEqual(states, [])
			XCTAssertEqual(session.model.state, state)
		}
	}

	func testForwardWhilePausedMovesWithoutASound() {
		let session = paused()
		XCTAssertEqual(session.callsDuring(session.model.forward), [.stop])
		XCTAssertEqual(session.model.state, .paused)
		XCTAssertEqual(session.callsDuring(session.model.play), [.speak("One", voiceId: "karen", run: 3)])
	}

	func testForwardOnTheLastBlockFinishes() {
		for session in [preparing(at: 3), speaking(at: 3), paused(at: 3)] {
			XCTAssertEqual(session.callsDuring(session.model.forward), [.stop])
			XCTAssertEqual(session.model.state, .finished)
		}
	}

	func testTheSkipsChangeNothingWhenNothingIsActive() {
		for (session, state) in [
			(finished(), ListenState.finished),
			(stopped(at: 1), .stopped),
			(voiceless(at: 1), .noVoice(language: "Icelandic")),
		] {
			XCTAssertEqual(session.callsDuring(session.model.forward), [])
			XCTAssertEqual(session.callsDuring(session.model.back), [])
			XCTAssertEqual(session.model.state, state)
		}
	}

	func testBackUnderThreeSecondsGoesToTheBlockBefore() {
		let session = speaking(at: 2)
		session.wait(2.9)
		XCTAssertEqual(session.callsDuring(session.model.back), [.speak("One", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.state, .speaking)
	}

	func testBackFromThreeSecondsRepeatsTheBlock() {
		let session = speaking(at: 2)
		session.wait(3)
		XCTAssertEqual(session.callsDuring(session.model.back), [.speak("Two", voiceId: "karen", run: 2)])
	}

	func testBackBeforeAnySoundGoesToTheBlockBefore() {
		let session = preparing(at: 2)
		session.wait(10)
		XCTAssertEqual(session.callsDuring(session.model.back), [.speak("One", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testTwoQuickTapsGoBackTwoBlocks() {
		let session = speaking(at: 3)
		XCTAssertEqual(
			session.callsDuring {
				session.model.back()
				session.model.back()
			},
			[.speak("Two", voiceId: "karen", run: 2), .speak("One", voiceId: "karen", run: 3)]
		)
	}

	func testBackOnTheFirstBlockRepeatsIt() {
		let session = speaking()
		XCTAssertEqual(session.callsDuring(session.model.back), [.speak("Title", voiceId: "karen", run: 2)])
	}

	func testBackWhilePausedMovesWithoutASound() {
		let session = paused(at: 2)
		XCTAssertEqual(session.callsDuring(session.model.back), [.stop])
		XCTAssertEqual(session.model.state, .paused)
		XCTAssertEqual(session.callsDuring(session.model.play), [.speak("One", voiceId: "karen", run: 3)])
	}

	func testTheHeardTimeAddsUpOverAPauseWithoutCountingIt() {
		let short = speaking(at: 2)
		short.wait(1.5)
		short.model.pause()
		short.wait(60)
		short.model.play()
		short.wait(1.4)
		XCTAssertEqual(short.callsDuring(short.model.back), [.speak("One", voiceId: "karen", run: 2)])

		let long = speaking(at: 2)
		long.wait(1.5)
		long.model.pause()
		long.wait(60)
		long.model.play()
		long.wait(1.5)
		XCTAssertEqual(long.callsDuring(long.model.back), [.speak("Two", voiceId: "karen", run: 2)])
	}

	func testTheHeardTimeOfAPausedBlockStandsStill() {
		let session = speaking(at: 2)
		session.wait(3)
		session.model.pause()
		session.wait(60)
		session.model.back()
		XCTAssertEqual(session.callsDuring(session.model.play), [.speak("Two", voiceId: "karen", run: 3)])
	}

	func testTheFirstSoundTurnsPreparingIntoSpeaking() {
		let session = preparing()
		XCTAssertEqual(session.statesDuring { session.model.started(run: 1) }, [.speaking])
	}

	func testTheNextBlocksSoundKeepsSpeakingAndCountsFromThen() {
		let session = speaking(at: 1)
		session.wait(10)
		session.model.finished(run: 1)
		session.wait(10)
		session.model.started(run: 2)
		session.wait(2)
		XCTAssertEqual(session.model.state, .speaking)
		XCTAssertEqual(session.callsDuring(session.model.back), [.speak("One", voiceId: "karen", run: 3)])
	}

	func testAStartReportedAfterThePauseChangesNothing() {
		let session = paused()
		session.model.started(run: 1)
		XCTAssertEqual(session.model.state, .paused)
	}

	func testAFinishedBlockIsFollowedByTheNext() {
		let session = speaking()
		XCTAssertEqual(session.callsDuring { session.model.finished(run: 1) }, [.speak("One", voiceId: "karen", run: 2)])
		XCTAssertEqual(session.model.state, .speaking)
	}

	func testTheLastFinishedBlockEndsTheArticle() {
		let session = speaking(at: 3)
		XCTAssertEqual(session.callsDuring { session.model.finished(run: 1) }, [.stop])
		XCTAssertEqual(session.model.state, .finished)
	}

	func testAFailureStopsAnActiveSession() {
		for session in [preparing(), speaking(), paused()] {
			session.model.failed(run: 1)
			XCTAssertEqual(session.model.state, .stopped)
		}
	}

	func testAFailureAfterTheEndChangesNothing() {
		let session = finished()
		session.model.failed(run: 2)
		XCTAssertEqual(session.model.state, .finished)
	}

	func testAnOldRunChangesNothingAfterASkip() {
		let session = preparing()
		session.model.forward()
		let calls = session.callsDuring {
			session.model.started(run: 1)
			session.model.finished(run: 1)
			session.model.failed(run: 1)
		}
		XCTAssertEqual(calls, [])
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testAnOldRunChangesNothingAfterAPauseBeforeAnySound() {
		let session = pausedUnheard()
		let calls = session.callsDuring {
			session.model.started(run: 1)
			session.model.finished(run: 1)
			session.model.failed(run: 1)
		}
		XCTAssertEqual(calls, [])
		XCTAssertEqual(session.model.state, .paused)
	}

	func testAnOldRunChangesNothingAfterAClose() {
		let session = preparing()
		session.model.close()
		let calls = session.callsDuring {
			session.model.started(run: 1)
			session.model.finished(run: 1)
			session.model.failed(run: 1)
		}
		XCTAssertEqual(calls, [])
		XCTAssertNil(session.model.article)
		XCTAssertEqual(session.announced, [])
	}

	func testAnInterruptionPausesAndItsEndPlays() {
		let session = speaking()
		XCTAssertEqual(session.callsDuring(session.model.interrupted), [.pause])
		XCTAssertEqual(session.model.state, .paused)
		XCTAssertEqual(session.callsDuring(session.model.interruptionEnded), [.resume])
		XCTAssertEqual(session.model.state, .speaking)
	}

	func testAnInterruptionBeforeAnySoundBeginsAgainAtItsEnd() {
		let session = preparing(at: 1)
		XCTAssertEqual(session.callsDuring(session.model.interrupted), [.stop])
		XCTAssertEqual(session.callsDuring(session.model.interruptionEnded), [.speak("One", voiceId: "karen", run: 3)])
	}

	func testAVoiceTheReaderHadPausedStaysPaused() {
		let session = paused()
		XCTAssertEqual(session.callsDuring(session.model.interrupted), [])
		XCTAssertEqual(session.callsDuring(session.model.interruptionEnded), [])
		XCTAssertEqual(session.model.state, .paused)
	}

	func testPlayForgetsTheInterruption() {
		let session = speaking()
		session.model.interrupted()
		session.model.play()
		session.model.pause()
		XCTAssertEqual(session.callsDuring(session.model.interruptionEnded), [])
		XCTAssertEqual(session.model.state, .paused)
	}

	func testANewBeginForgetsTheInterruption() {
		let session = speaking()
		session.model.interrupted()
		session.model.listen(to: article(id: "a2"))
		session.model.pause()
		XCTAssertEqual(session.callsDuring(session.model.interruptionEnded), [])
		XCTAssertEqual(session.model.state, .paused)
	}

	func testCloseForgetsTheInterruption() {
		let session = speaking()
		session.model.interrupted()
		session.model.close()
		XCTAssertEqual(session.callsDuring(session.model.interruptionEnded), [])
	}

	func testTheEndOfAnInterruptionDoesNotReplayAnArticleSkippedToItsEnd() {
		let session = speaking(at: 3)
		session.model.interrupted()
		session.model.forward()
		XCTAssertEqual(session.callsDuring(session.model.interruptionEnded), [])
		XCTAssertEqual(session.model.state, .finished)
	}

	func testCloseStopsAndTakesTheArticleAway() {
		let session = speaking()
		XCTAssertEqual(session.callsDuring(session.model.close), [.stop])
		XCTAssertNil(session.model.article)
	}

	func testNothingSoundsAfterAClose() {
		let session = speaking()
		session.model.close()
		let calls = session.callsDuring {
			session.model.play()
			session.model.pause()
			session.model.forward()
			session.model.back()
			session.model.interrupted()
			session.model.interruptionEnded()
		}
		XCTAssertEqual(calls, [])
	}

	func testTheClosedArticleBeginsAgain() {
		let session = speaking()
		session.model.close()
		XCTAssertEqual(session.callsDuring { session.model.listen(to: article(start: 1)) }, [.speak("One", voiceId: "karen", run: 3)])
		XCTAssertEqual(session.model.article, article(start: 1))
		XCTAssertEqual(session.model.state, .preparing)
	}

	func testOnlyTheEndAMissingVoiceAndAStoppedVoiceAreAnnounced() {
		let session = speaking(at: 2)
		session.model.pause()
		session.model.play()
		session.model.failed(run: 1)
		session.voiceId = nil
		session.model.play()
		session.voiceId = "sigga"
		session.model.play()
		session.model.started(run: 3)
		session.model.finished(run: 3)
		session.model.started(run: 4)
		session.model.finished(run: 4)
		session.model.play()
		session.model.close()
		XCTAssertEqual(session.announced, [
			"The voice stopped.",
			"No Icelandic voice on this device. Add one in its settings, then try again.",
			"Finished",
		])
	}
}

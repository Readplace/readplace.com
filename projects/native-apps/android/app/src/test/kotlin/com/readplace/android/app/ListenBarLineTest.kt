package com.readplace.android.app

import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.listen.ListenArticle
import com.readplace.android.core.listen.ListenSession
import com.readplace.android.core.listen.ListenState
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class ListenBarLineTest {
	private fun line(state: ListenState, pageLabel: String? = null, wordsLocale: Locale = Locale.US): ListenBarLine =
		ListenBarLine.of(
			ListenSession(
				article = ListenArticle(
					articleId = "a1",
					title = "The tide tables",
					siteName = "Harbour Notes",
					pageLabel = pageLabel,
					start = 0,
					blocks = listOf("The tide tables", "First."),
				),
				index = 1,
				state = state,
			),
			EnUsTranslations,
			wordsLocale,
		)

	@Test
	fun `preparing offers pause and the skips`() {
		assertEquals(
			ListenBarLine.Controls(words = "Preparing…", pageLabel = null, middle = ListenMiddle.PAUSE, canSkip = true, isAnnounced = false),
			line(ListenState.Preparing),
		)
	}

	@Test
	fun `speaking offers pause and the skips`() {
		assertEquals(
			ListenBarLine.Controls(words = "Reading aloud", pageLabel = null, middle = ListenMiddle.PAUSE, canSkip = true, isAnnounced = false),
			line(ListenState.Speaking),
		)
	}

	@Test
	fun `paused offers play and the skips whether or not the block was heard`() {
		val paused = ListenBarLine.Controls(words = "Paused", pageLabel = "Page 2 of 9", middle = ListenMiddle.PLAY, canSkip = true, isAnnounced = false)

		assertEquals(
			listOf(paused, paused),
			listOf(true, false).map { line(ListenState.Paused(heard = it), pageLabel = "Page 2 of 9") },
		)
	}

	@Test
	fun `finished offers to listen again without the skips and is announced`() {
		assertEquals(
			ListenBarLine.Controls(words = "Finished", pageLabel = null, middle = ListenMiddle.AGAIN, canSkip = false, isAnnounced = true),
			line(ListenState.Finished),
		)
	}

	@Test
	fun `no voice names the language in the words' own language`() {
		assertEquals(
			listOf(
				ListenBarLine.Failure(words = "No Icelandic voice on this device. Add one in its settings, then try again."),
				ListenBarLine.Failure(words = "No Isländisch voice on this device. Add one in its settings, then try again."),
			),
			listOf(Locale.US, Locale.GERMANY).map { line(ListenState.NoVoice(languageTag = "is"), wordsLocale = it) },
		)
	}

	@Test
	fun `stopped says the voice stopped`() {
		assertEquals(ListenBarLine.Failure(words = "The voice stopped."), line(ListenState.Stopped))
	}
}

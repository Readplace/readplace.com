package com.readplace.android.app

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTouchHeightIsEqualTo
import androidx.compose.ui.test.assertTouchWidthIsEqualTo
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.listen.ListenArticle
import com.readplace.android.core.listen.ListenSession
import com.readplace.android.core.listen.ListenState
import com.readplace.android.testing.ComposeHostActivityRule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.util.Locale

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
class ListenBarTest {
	@get:Rule(order = 0)
	val host = ComposeHostActivityRule()

	@get:Rule(order = 1)
	val compose = createComposeRule()

	private val calls = mutableListOf<String>()
	private var shown by mutableStateOf(lineOf(ListenState.Speaking))
	private val longWords = "These words are long enough to wrap on to several lines of a narrow bar"
	private val wrapping = ListenBarLine.Controls(
		words = longWords,
		pageLabel = null,
		middle = ListenMiddle.PAUSE,
		canSkip = true,
		isAnnounced = false,
	)

	private fun lineOf(state: ListenState, pageLabel: String? = null): ListenBarLine {
		val article = ListenArticle(
			articleId = "tides",
			title = "Tides",
			siteName = "example.com",
			pageLabel = pageLabel,
			start = 0,
			blocks = listOf("Tides", "The sea rises."),
		)
		return ListenBarLine.of(ListenSession(article = article, index = 0, state = state), EnUsTranslations, Locale.US)
	}

	private fun show(line: ListenBarLine, fontScale: Float = 1f) {
		shown = line
		compose.setContent {
			DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale)) {
				ReadplaceTheme {
					Box(modifier = Modifier.testTag("bar")) {
						ListenBar(
							line = shown,
							onBack = { calls += "back" },
							onPlay = { calls += "play" },
							onPause = { calls += "pause" },
							onForward = { calls += "forward" },
							onClose = { calls += "close" },
						)
					}
				}
			}
		}
	}

	private fun swapTo(line: ListenBarLine) {
		shown = line
		compose.waitForIdle()
		calls.clear()
	}

	private fun tapEach(vararg names: String): List<String> {
		for (name in names) {
			compose.onNodeWithContentDescription(name).performClick()
		}
		return calls
	}

	private fun nodeIdOf(name: String): Int = compose.onNodeWithContentDescription(name).fetchSemanticsNode().id

	private fun boundsOf(name: String) = compose.onNodeWithContentDescription(name).getUnclippedBoundsInRoot()

	private fun roomFor(words: String): Dp {
		val layouts = mutableListOf<TextLayoutResult>()
		compose.onNodeWithText(words).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
		return with(compose.density) { layouts.single().layoutInput.constraints.maxWidth.toDp() }
	}

	private fun liveRegions(): List<LiveRegionMode> =
		compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion), useUnmergedTree = true)
			.fetchSemanticsNodes()
			.map { it.config[SemanticsProperties.LiveRegion] }

	private fun spokenOrder(): List<String> =
		compose.onAllNodes(hasClickAction() or SemanticsMatcher.keyIsDefined(SemanticsProperties.Text))
			.fetchSemanticsNodes()
			.map { node ->
				val name = node.config.getOrElse(SemanticsProperties.ContentDescription) { emptyList() }
				name.ifEmpty { node.config[SemanticsProperties.Text].map { it.text } }.single()
			}

	@Test
	fun `each button calls its own action`() {
		show(lineOf(ListenState.Preparing))
		assertEquals(
			listOf("back", "pause", "forward", "close"),
			tapEach("Back a paragraph", "Pause", "Forward a paragraph", "Stop listening"),
		)

		swapTo(lineOf(ListenState.Paused(heard = true)))
		assertEquals(
			listOf("back", "play", "forward", "close"),
			tapEach("Back a paragraph", "Play", "Forward a paragraph", "Stop listening"),
		)

		swapTo(lineOf(ListenState.Finished))
		assertEquals(listOf("play", "close"), tapEach("Listen again", "Stop listening"))
	}

	@Test
	fun `a screen reader stays on the middle button when it changes`() {
		show(lineOf(ListenState.Speaking))
		val middle = nodeIdOf("Pause")

		swapTo(lineOf(ListenState.Paused(heard = true)))
		assertEquals(middle, nodeIdOf("Play"))

		swapTo(lineOf(ListenState.Finished))
		assertEquals(middle, nodeIdOf("Listen again"))
	}

	@Test
	fun `a failure offers another try and a way out`() {
		show(lineOf(ListenState.Stopped))

		compose.onNodeWithText("Try again").assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp).performClick()
		compose.onNodeWithContentDescription("Dismiss")
			.assertTouchWidthIsEqualTo(48.dp)
			.assertTouchHeightIsEqualTo(48.dp)
			.performClick()

		assertEquals(listOf("play", "close"), calls)
	}

	@Test
	fun `every button is large enough to tap`() {
		show(lineOf(ListenState.Speaking))
		val middles = listOf(
			ListenState.Speaking to "Pause",
			ListenState.Paused(heard = true) to "Play",
			ListenState.Finished to "Listen again",
		)
		for ((state, middle) in middles) {
			swapTo(lineOf(state))
			for (name in listOf("Back a paragraph", middle, "Forward a paragraph", "Stop listening")) {
				compose.onNodeWithContentDescription(name).assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
			}
		}
	}

	@Test
	fun `the end of the article turns both skips off`() {
		show(lineOf(ListenState.Speaking))
		compose.onNodeWithContentDescription("Back a paragraph").assertIsEnabled()
		compose.onNodeWithContentDescription("Forward a paragraph").assertIsEnabled()

		swapTo(lineOf(ListenState.Finished))
		compose.onNodeWithContentDescription("Back a paragraph").assertIsNotEnabled()
		compose.onNodeWithContentDescription("Forward a paragraph").assertIsNotEnabled()
		compose.onNodeWithContentDescription("Listen again").assertIsEnabled()

		assertEquals(emptyList<String>(), tapEach("Back a paragraph", "Forward a paragraph"))
	}

	@Test
	fun `only the end and the failures speak over the article`() {
		show(lineOf(ListenState.Speaking))
		for (state in listOf(ListenState.Preparing, ListenState.Speaking, ListenState.Paused(heard = true))) {
			swapTo(lineOf(state, pageLabel = "Page 2 of 9"))
			assertEquals(emptyList<LiveRegionMode>(), liveRegions())
		}
		for (state in listOf(ListenState.Finished, ListenState.NoVoice("de"), ListenState.Stopped)) {
			swapTo(lineOf(state))
			assertEquals(listOf(LiveRegionMode.Polite), liveRegions())
		}

		swapTo(lineOf(ListenState.Finished))
		compose.onNode(hasText("Finished") and SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
			.assertExists()
	}

	@Test
	fun `the words come before the buttons`() {
		show(lineOf(ListenState.Speaking, pageLabel = "Page 2 of 9"))

		assertEquals(
			listOf("Reading aloud", "Page 2 of 9", "Back a paragraph", "Pause", "Forward a paragraph", "Stop listening"),
			spokenOrder(),
		)
	}

	@Test
	fun `the buttons sit beside the words`() {
		show(wrapping)
		val bar = compose.onNodeWithTag("bar").getUnclippedBoundsInRoot()
		val words = compose.onNodeWithText(longWords).getUnclippedBoundsInRoot()
		val back = boundsOf("Back a paragraph")
		val pause = boundsOf("Pause")
		val forward = boundsOf("Forward a paragraph")
		val close = boundsOf("Stop listening")

		assertEquals(16.dp, words.left - bar.left)
		assertEquals(10.dp, back.left - (words.left + roomFor(longWords)))
		assertEquals(back.right, pause.left)
		assertEquals(pause.right, forward.left)
		assertEquals(8.dp, close.left - forward.right)
		assertEquals(4.dp, bar.right - close.right)
		assertEquals(listOf(48.dp, 48.dp, 48.dp, 48.dp), listOf(back, pause, forward, close).map { it.width })
	}

	@Test
	fun `a short line leaves four dp around the buttons under the border`() {
		show(lineOf(ListenState.Speaking))
		val bar = compose.onNodeWithTag("bar").getUnclippedBoundsInRoot()
		val pause = boundsOf("Pause")

		assertEquals(1.dp + 4.dp, pause.top - bar.top)
		assertEquals(4.dp, bar.bottom - pause.bottom)
		assertEquals(1.dp + 4.dp + 48.dp + 4.dp, bar.height)
	}

	@Test
	fun `large text puts the buttons under the words`() {
		show(lineOf(ListenState.Speaking, pageLabel = "Page 2 of 9"), fontScale = 1.3f)
		val bar = compose.onNodeWithTag("bar").getUnclippedBoundsInRoot()
		val words = compose.onNodeWithText("Reading aloud").getUnclippedBoundsInRoot()
		val page = compose.onNodeWithText("Page 2 of 9").getUnclippedBoundsInRoot()
		val buttons = listOf("Back a paragraph", "Pause", "Forward a paragraph", "Stop listening").map(::boundsOf)

		assertEquals(16.dp, words.left - bar.left)
		assertEquals(1.dp + 4.dp, words.top - bar.top)
		assertEquals(listOf(10.dp, 10.dp, 10.dp, 10.dp), buttons.map { it.top - page.bottom })
		assertEquals(4.dp, bar.right - buttons.last().right)
		assertEquals(4.dp, bar.bottom - buttons.last().bottom)
	}

	@Test
	fun `text just under the large size keeps the buttons beside the words`() {
		show(lineOf(ListenState.Speaking), fontScale = 1.29f)
		val words = compose.onNodeWithText("Reading aloud").getUnclippedBoundsInRoot()

		assertTrue(words.bottom > boundsOf("Pause").top)
	}
}

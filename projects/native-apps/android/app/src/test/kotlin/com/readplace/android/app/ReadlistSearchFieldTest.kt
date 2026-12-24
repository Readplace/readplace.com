package com.readplace.android.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import com.readplace.android.core.ClearFind
import com.readplace.android.core.FindArticles
import com.readplace.android.core.SirenAction
import com.readplace.android.core.SirenField
import com.readplace.android.testing.ComposeHostActivityRule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ReadlistSearchFieldTest {
	@get:Rule(order = 0)
	val host = ComposeHostActivityRule()

	@get:Rule(order = 1)
	val compose = createComposeRule()

	private val idle = SearchControl(title = "Search articles or sources", text = "", isBusy = false, isEnabled = true)
	private val clear = ClearControl(title = "Clear search", isBusy = false, isEnabled = true)
	private val calls = mutableListOf<String>()

	private fun show(search: SearchControl) {
		var shown by mutableStateOf(search)
		compose.setContent {
			ReadplaceTheme {
				ReadlistSearchField(
					search = shown,
					onType = {
						calls += "type $it"
						shown = shown.copy(text = it)
					},
					onSubmit = { calls += "submit" },
					onClearText = { calls += "clear" },
				)
			}
		}
	}

	private fun speaks(state: String) = SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, state)

	@Test
	fun `typing and submitting reach the reader's list`() {
		show(idle)

		compose.onNodeWithContentDescription("Search articles or sources").assertHeightIsAtLeast(48.dp).performTextInput("rust")
		compose.onNodeWithContentDescription("Search articles or sources").performImeAction()

		assertEquals(listOf("type rust", "submit"), calls)
	}

	@Test
	fun `the field keeps its name with text`() {
		show(idle.copy(text = "rust"))

		compose.onNodeWithContentDescription("Search articles or sources").assertTextContains("rust")
		compose.onNodeWithContentDescription("Clear text").performClick()

		assertEquals(listOf("clear"), calls)
	}

	@Test
	fun `a pending search speaks its state`() {
		show(idle.copy(text = "rust", isBusy = true))

		compose.onNodeWithContentDescription("Search articles or sources").assert(speaks("Updating the list"))
		assertEquals(0, compose.onAllNodesWithContentDescription("Clear text").fetchSemanticsNodes().size)
		compose.onNodeWithContentDescription("Search articles or sources")
			.assert(SemanticsMatcher.keyNotDefined(SemanticsActions.SetText))
	}

	@Test
	fun `the field is off while the list cannot be replaced`() {
		show(idle.copy(text = "rust", isEnabled = false))

		compose.onNodeWithContentDescription("Search articles or sources").assertIsNotEnabled()
		compose.onNodeWithContentDescription("Clear text").assertIsNotEnabled()
	}

	@Test
	fun `the no-match view scrolls`() {
		compose.setContent {
			ReadplaceTheme { NoMatches(title = "No matching articles", clear = clear, onClear = { calls += "results" }) }
		}

		compose.onNode(hasScrollAction()).assertIsDisplayed()
		compose.onNodeWithText("No matching articles").assertIsDisplayed()
		compose.onNodeWithText("Clear search").assertHeightIsAtLeast(48.dp).performClick()

		assertEquals(listOf("results"), calls)
	}

	@Test
	fun `a pending clear speaks its state and ignores a second tap`() {
		compose.setContent {
			ReadplaceTheme { ClearResultsLink(clear = clear.copy(isBusy = true), onClear = { calls += "results" }) }
		}

		compose.onNodeWithText("Clear search").assert(speaks("Updating the list")).performClick()

		assertEquals(emptyList<String>(), calls)
	}

	private val state = ReadingListState(collectionAffordances = emptyList(), readerBaseUrl = "https://readplace.test", holdsPage = true)
	private val nothingFound = state.copy(
		findArticles = FindArticles(
			clear = ClearFind(title = "Clear search", href = "/plain"),
			clearSearch = null,
			clearFilters = null,
			noMatchesTitle = "No matching articles",
		),
	)

	@Test
	fun `no match stays until Clear is accepted`() {
		val clearing = nothingFound.copy(isLoading = true, pendingReplacement = ListReplacement(href = "/plain", source = ReplacementSource.Clear))
		val afterATabChange = state.copy(isLoading = true, holdsPage = false)

		assertEquals(
			listOf(ListBody.NoMatch("No matching articles"), ListBody.NoMatch("No matching articles"), ListBody.Loading),
			listOf(nothingFound, clearing, afterATabChange).map(ListBody::of),
		)
		assertEquals(listOf(false, true, null), listOf(nothingFound, clearing, afterATabChange).map { ClearControl.of(it)?.isBusy })
	}

	@Test
	fun `a list and an empty list draw their own bodies`() {
		assertEquals(
			listOf(ListBody.Articles, ListBody.Articles, ListBody.Empty),
			listOf(state.copy(articles = listOf(sampleArticle("a1"))), state.copy(articles = listOf(sampleArticle("a1")), isLoading = true), state).map(ListBody::of),
		)
	}

	@Test
	fun `no match announces its title`() {
		assertEquals("No matching articles", ResultsHeaderPresentation.announcement(nothingFound.copy(totalLabel = "0 Saved Articles")))
	}

	@Test
	fun `an action without text offers no search`() {
		fun offering(vararg fields: SirenField) =
			state.copy(findAction = SirenAction(name = "find-articles", href = "/queue", method = "GET", title = null, type = null, fields = fields.toList()))
		val text = SirenField(name = "q", type = "search", value = null, title = "Search articles or sources")

		assertNull(SearchControl.of(state))
		assertNull(SearchControl.of(offering(SirenField(name = "find", type = "hidden", value = "articles"))))
		assertEquals(idle, SearchControl.of(offering(text)))
	}
}

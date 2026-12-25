package com.readplace.android.app

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertTouchHeightIsEqualTo
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.SirenAction
import com.readplace.android.core.SirenField
import com.readplace.android.testing.ComposeHostActivityRule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w320dp-h640dp-xxhdpi")
class ReadlistFilterSheetTest {
	@get:Rule(order = 0)
	val host = ComposeHostActivityRule()

	@get:Rule(order = 1)
	val compose = createComposeRule()

	private val calls = mutableListOf<String>()

	private fun showSheet(clearTitle: String? = null, canApply: Boolean = true, fontScale: Float = 1f) {
		var draft by mutableStateOf(sampleFilters(ticked = setOf("under-5")))
		compose.setContent {
			DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale)) {
				ReadplaceTheme {
					Column(modifier = Modifier.fillMaxSize()) {
						FilterSheetContents(
							draft = draft,
							clearTitle = clearTitle,
							canApply = canApply,
							onToggle = { field, value ->
								calls += "$field $value"
								draft = draft.toggled(field = field, value = value)
							},
							onClear = { calls += "clear" },
							onApply = { calls += "apply" },
						)
					}
				}
			}
		}
	}

	@Test
	fun `a chip reads as a checkbox with its state`() {
		showSheet()
		val isCheckbox = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Checkbox)

		compose.onNodeWithText("Under 5 min").assert(isCheckbox).assertIsSelected()
		compose.onNodeWithText("This week").assertIsNotSelected().assertTouchHeightIsEqualTo(48.dp).performClick()
		compose.onNodeWithText("This week").assertIsSelected()
		compose.onNodeWithText("Reading time").assert(isHeading())
		compose.onNodeWithText("Filters").assert(isHeading())

		assertEquals(listOf("saved week"), calls)
	}

	@Test
	fun `Apply stays reachable`() {
		showSheet(clearTitle = "Clear filters", fontScale = 2f)

		compose.onNodeWithText("Apply filters").assertIsDisplayed().assertHeightIsAtLeast(48.dp).performClick()
		compose.onNodeWithText("Older").performScrollTo().assertIsDisplayed()
		val first = compose.onNodeWithText("Today").getUnclippedBoundsInRoot()
		val last = compose.onNodeWithText("Older").getUnclippedBoundsInRoot()
		assertTrue("the chips wrap inside 320dp, got $first and $last", last.top > first.top && last.right <= 320.dp)

		assertEquals(listOf("apply"), calls)
	}

	@Test
	fun `the clear link needs an applied filter`() {
		showSheet(clearTitle = "Clear filters")
		compose.onNodeWithText("Clear filters").performClick()

		assertEquals(listOf("clear"), calls)
	}

	@Test
	fun `the sheet cannot apply while the list cannot be replaced`() {
		showSheet(canApply = false)

		compose.onNodeWithText("Apply filters").assertIsNotEnabled()
		assertEquals(0, compose.onAllNodesWithText("Clear filters").fetchSemanticsNodes().size)
	}

	private fun showButton(filters: FiltersControl, fontScale: Float = 1f) {
		val search = SearchControl(title = "Search articles or sources", text = "rust", isBusy = false, isEnabled = true)
		compose.setContent {
			DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale)) {
				ReadplaceTheme {
					FindArticlesRow(
						search = { placed -> ReadlistSearchField(search = search, onType = {}, onSubmit = {}, onClearText = {}, modifier = placed) },
						filters = { placed -> FiltersButton(filters = filters, onOpen = { calls += "open" }, modifier = placed) },
					)
				}
			}
		}
	}

	private val button = FiltersControl(title = "Filters", isApplied = false, isBusy = false, isEnabled = true)

	@Test
	fun `the button ends the search row and opens the sheet`() {
		showButton(button)

		val field = compose.onNodeWithText("rust").getUnclippedBoundsInRoot()
		val filters = compose.onNodeWithText("Filters").assertHeightIsAtLeast(48.dp).getUnclippedBoundsInRoot()
		compose.onNodeWithText("Filters").performClick()

		assertTrue("the button follows the field on its line, got $field and $filters", filters.left >= field.right && filters.top < field.bottom)
		assertEquals(listOf("open"), calls)
	}

	@Test
	fun `the button sits below the field at large text`() {
		showButton(button, fontScale = 2f)

		val field = compose.onNodeWithText("rust").getUnclippedBoundsInRoot()
		val filters = compose.onNodeWithText("Filters").getUnclippedBoundsInRoot()

		assertTrue("the button is below the field, got $field and $filters", filters.top >= field.bottom)
	}

	@Test
	fun `a pending filter speaks its state`() {
		showButton(button.copy(isBusy = true))

		compose.onNodeWithText("Filters")
			.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Updating the list"))
			.performClick()

		assertEquals(emptyList<String>(), calls)
	}

	@Test
	fun `the button counts the applied options`() {
		fun control(ticked: Set<String>, source: ReplacementSource? = null) = FiltersControl.of(
			ReadingListState(
				collectionAffordances = emptyList(),
				readerBaseUrl = "https://readplace.test",
				holdsPage = true,
				findAction = findAction(sampleFilters(ticked).groups),
				pendingReplacement = source?.let { ListReplacement(href = "/sample", source = it) },
			),
			EnUsTranslations,
		)

		assertEquals(button, control(ticked = emptySet()))
		assertEquals(button.copy(title = "Filters (2)", isApplied = true, isBusy = true), control(ticked = setOf("5-10", "week"), source = ReplacementSource.Filters))
		assertNull(
			FiltersControl.of(
				ReadingListState(collectionAffordances = emptyList(), readerBaseUrl = "https://readplace.test", findAction = findAction(emptyList())),
				EnUsTranslations,
			),
		)
	}

	private fun findAction(fields: List<SirenField>) =
		SirenAction(name = "find-articles", href = "/queue", method = "GET", title = null, type = null, fields = fields)
}

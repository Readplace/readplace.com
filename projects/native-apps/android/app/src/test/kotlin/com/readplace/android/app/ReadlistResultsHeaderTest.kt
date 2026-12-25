package com.readplace.android.app

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import com.readplace.android.core.SortChoice
import com.readplace.android.core.SortDirection
import com.readplace.android.testing.ComposeHostActivityRule
import org.junit.Assert.assertEquals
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
class ReadlistResultsHeaderTest {
	@get:Rule(order = 0)
	val host = ComposeHostActivityRule()

	@get:Rule(order = 1)
	val compose = createComposeRule()

	private val newest = SortChoice(label = "Newest first", direction = SortDirection.Descending, href = "/sample/r9", isCurrent = true)
	private val oldest = SortChoice(label = "Oldest first", direction = SortDirection.Ascending, href = "/sample/r8", isCurrent = false)
	private val chosen = mutableListOf<SortChoice>()

	private fun show(count: String? = "41 Saved Articles", fontScale: Float = 1f, isBusy: Boolean = false) {
		val sort = ResultsHeaderPresentation.SortControl(
			current = newest,
			choices = listOf(newest, oldest),
			spokenState = if (isBusy) "Updating the list" else "Newest first",
			isBusy = isBusy,
			isEnabled = true,
		)
		compose.setContent {
			DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale)) {
				ReadplaceTheme {
					ReadlistResultsHeader(presentation = ResultsHeaderPresentation(count = count, sort = sort), onChoose = { chosen += it })
				}
			}
		}
	}

	private fun speaks(state: String) = SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, state)

	@Test
	fun `the sort button speaks its choice and is large enough to tap`() {
		show()

		compose.onNodeWithContentDescription("Sort order").assert(speaks("Newest first")).assertHeightIsAtLeast(48.dp)
		compose.onNodeWithText("41 Saved Articles").assertIsDisplayed()
	}

	@Test
	fun `choosing another order sends it`() {
		show()

		compose.onNodeWithContentDescription("Sort order").performClick()
		compose.onNodeWithText("Newest first").assertIsSelected()
		compose.onNodeWithText("Oldest first").performClick()

		assertEquals(listOf(oldest), chosen)
	}

	@Test
	fun `choosing the current order calls nothing`() {
		show()

		compose.onNodeWithContentDescription("Sort order").performClick()
		compose.onNodeWithText("Newest first").performClick()

		assertEquals(emptyList<SortChoice>(), chosen)
	}

	@Test
	fun `a pending sort opens no menu`() {
		show(isBusy = true)

		compose.onNodeWithContentDescription("Sort order").assert(speaks("Updating the list")).performClick()

		compose.onAllNodesWithText("Oldest first").fetchSemanticsNodes().let { assertEquals(0, it.size) }
	}

	@Test
	fun `a narrow header hides the count and wraps the sort label`() {
		show(count = "9999+ Saved Articles", fontScale = 2f)

		compose.onNodeWithText("9999+ Saved Articles").assertIsNotDisplayed()
		val button = compose.onNodeWithContentDescription("Sort order").getUnclippedBoundsInRoot()
		assertTrue("the button stays on screen, got $button", button.left >= 0.dp && button.right <= 320.dp)
		assertTrue("the label is shown whole, got ${button.height}", button.height >= 48.dp)
	}

	@Test
	fun `a failure offers Try again and can be dismissed`() {
		val calls = mutableListOf<String>()
		compose.setContent {
			ReadplaceTheme { ReplacementFailureBanner(onTryAgain = { calls += "retry" }, onDismiss = { calls += "dismiss" }) }
		}

		compose.onNodeWithText("Couldn’t update the list. Try again in a moment.").assertIsDisplayed()
		compose.onNodeWithText("Try again").assertHeightIsAtLeast(48.dp).performClick()
		compose.onNodeWithContentDescription("Dismiss").performClick()

		assertEquals(listOf("retry", "dismiss"), calls)
	}
}

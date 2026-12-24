package com.readplace.android.share

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import com.readplace.android.app.ResourceTranslations
import com.readplace.android.core.ServerMessage
import com.readplace.android.pixel.Appearance
import com.readplace.android.pixel.PIXEL_DEVICE
import com.readplace.android.pixel.captureLeaf
import com.readplace.android.testing.ComposeHostActivityRule
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = PIXEL_DEVICE)
class ShareStatusCardTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()
	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private val account = ShareRelatedLink("Account", "https://readplace.com/next?platform=android&shell=app", null)
	private val reset = "Your allowance resets at Dec 19, 2026, 00:00 UTC."
	private val reached = "You've reached today's limit for new saves. $reset"

	private fun saved(notice: String) = SaveSharedOutcome.Saved(
		listOf(
			ServerMessage("success", ServerMessage.Content("text/html", "Article saved")),
			ServerMessage("success", ServerMessage.Content("text/html", "Saved to your reading list")),
			ServerMessage("warning", ServerMessage.Content("text/html", notice)),
		),
	)

	private fun render(state: String, outcome: SaveSharedOutcome, link: ShareRelatedLink?) {
		val sheet = ShareSheetState("").also {
			it.outcome = outcome
			it.canDismiss = true
			it.related = link
		}
		val image = compose.captureLeaf(appearance = Appearance.Light) {
			Box(Modifier.background(Color.Black.copy(alpha = 0.35f))) {
				ShareSheet(
					sheet = sheet,
					translations = ResourceTranslations(RuntimeEnvironment.getApplication().resources),
					onDismiss = {},
					onEnded = {},
					onDismissFile = {},
					onTryAgain = {},
				)
			}
		}
		image.encodePng(File("build/share-demo/android-$state.png"))
		compose.onNode(hasText(reset, substring = true)).assertIsDisplayed()
		if (link == null) {
			compose.onNode(hasText(account.title)).assertDoesNotExist()
		} else {
			compose.onNode(hasText(link.title)).assertIsDisplayed()
			compose.onNode(hasText("Done")).assertIsDisplayed()
		}
	}

	@Test fun `a low balance needs no action`() = render("low", saved("You have 6 free saves left today. $reset"), null)
	@Test fun `the last successful save has a link`() = render("exhausted", saved(reached), account)
	@Test fun `a refused save has a link`() = render("refused", SaveSharedOutcome.DailySaveLimitReached(reached), account)
}

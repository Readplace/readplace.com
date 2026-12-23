package com.readplace.android.app

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import com.readplace.android.core.Article
import com.readplace.android.core.ArticleSender
import com.readplace.android.core.ArticleVia
import com.readplace.android.core.SirenLink
import com.readplace.android.testing.ComposeHostActivityRule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h2000dp-xxhdpi")
class ArticleRowLayoutTest {
	@get:Rule(order = 0)
	val host = ComposeHostActivityRule()

	@get:Rule(order = 1)
	val compose = createComposeRule()

	private val title = "Two walks along a changing shore, and what the winter storms took from the dunes this year"
	private val notice = "This book is protected by DRM, so Readplace can't open it. Upload a copy without DRM to read it here."

	private val row = Article(
		id = "row-one",
		url = "https://example.org/display-only",
		title = title,
		siteName = "Field Journal of the Northern Coast",
		excerpt = "Two walks along a changing shore, one in the first week of winter and one at its end, after the storms.",
		imageUrl = null,
		readTimeLabel = "~12 min read",
		isRead = false,
		savedAt = Instant.parse("2026-11-10T00:00:00Z"),
		actions = emptyList(),
		links = emptyList(),
		readHref = "/sample/reader",
		processing = null,
		notice = notice,
		contentVersion = null,
		originalUrl = "https://example.org/coast",
		via = ArticleVia(label = "via Coastal Notes", sender = ArticleSender(name = "Coastal Notes", address = "letters@example.org")),
		uploadAgainLink = SirenLink(rel = listOf("upload-again"), href = "/upload", title = null),
	)

	private val emailLabel = "From letters@coastal.example via Inbox Email inbox-ab12cd@read.place"

	private val emailRow = row.copy(
		notice = null,
		uploadAgainLink = null,
		via = ArticleVia(label = emailLabel, sender = ArticleSender(name = "Coastal Notes", address = "letters@coastal.example")),
		sourceEmailLink = SirenLink(rel = listOf("source-email"), href = "/inbox/e1", title = null),
	)

	private val calls = mutableListOf<String>()
	private var fontScale by mutableFloatStateOf(1f)

	private fun show(article: Article, isListStored: Boolean = false) {
		compose.setContent {
			DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale)) {
				ReadplaceTheme {
					Column(modifier = Modifier.fillMaxWidth()) {
						ArticleRow(
							article = article,
							clock = Clock.fixed(Instant.parse("2026-11-12T00:00:00Z"), ZoneOffset.UTC),
							processingReceivedAt = null,
							isAvailableOffline = false,
							isListStored = isListStored,
							onOpen = if (article.readHref == null) null else ({ calls.add("open") }),
							onOpenOriginal = { calls.add("original $it") },
							onRecover = { calls.add("recover") },
							onOpenEmail = { calls.add("email ${it.href}") },
							translations = ResourceTranslations(RuntimeEnvironment.getApplication().resources),
						)
					}
				}
			}
		}
	}

	@Test
	fun `the title and notice are whole at every text size, and from large text nothing but the excerpt is cut`() {
		val scales = listOf(0.85f, 1f, 1.3f, 2f)
		show(row)
		val overflowing = scales.associateWith { scale ->
			fontScale = scale
			compose.waitForIdle()
			val wrapping = listOf(title, notice) + if (scale >= RowTextLimits.LARGE_TEXT_SCALE) listOf("Field Journal of the Northern Coast", "via Coastal Notes") else emptyList()
			wrapping.filter { isCut(textLayout(it)) }
		}
		assertEquals(scales.associateWith { emptyList<String>() }, overflowing)
	}

	@Test
	fun `no two of the row's own controls overlap at any text size`() {
		show(row)
		for (scale in listOf(1f, 2f)) {
			fontScale = scale
			compose.waitForIdle()
			val controls = listOf("Field Journal of the Northern Coast", "via Coastal Notes", "Upload again").map(::bounds)
			val overlaps = controls.indices.flatMap { a -> (a + 1 until controls.size).filter { b -> controls[a].overlaps(controls[b]) }.map { b -> a to b } }
			assertEquals("at scale $scale", emptyList<Pair<Int, Int>>(), overlaps)
		}
	}

	@Test
	fun `a row with no read link is not a button`() {
		show(row.copy(readHref = null))

		val node = compose.onNodeWithText(title).fetchSemanticsNode()
		assertFalse(node.config.contains(SemanticsActions.OnClick))
	}

	@Test
	fun `each control calls only its own handler`() {
		show(row)

		compose.onNodeWithText(title, useUnmergedTree = true).performClick()
		compose.onNodeWithText("Field Journal of the Northern Coast", useUnmergedTree = true).performClick()
		compose.onNodeWithText("via Coastal Notes", useUnmergedTree = true).performClick()
		compose.onNodeWithText("Upload again", useUnmergedTree = true).performClick()

		assertEquals(listOf("open", "original https://example.org/coast", "recover"), calls)
		assertEquals("letters@example.org", compose.onNodeWithText("letters@example.org", useUnmergedTree = true).fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.Text].single().text)
	}

	@Test
	fun `a label with a source email opens it, and the sender keeps a control of its own`() {
		show(emailRow)

		compose.onNodeWithText(emailLabel, useUnmergedTree = true).performClick()
		compose.onNodeWithText("letters@coastal.example", useUnmergedTree = true).assertDoesNotExist()
		assertEquals(listOf("email /inbox/e1"), calls)

		senderControl().assert(hasStateDescription("Collapsed")).performClick()
		compose.onNodeWithText("letters@coastal.example", useUnmergedTree = true).assertExists()
		senderControl().assert(hasStateDescription("Expanded")).performClick()
		compose.onNodeWithText("letters@coastal.example", useUnmergedTree = true).assertDoesNotExist()
		assertEquals(listOf("email /inbox/e1"), calls)
	}

	@Test
	fun `a source email with no named sender has no sender control`() {
		show(emailRow.copy(via = ArticleVia(label = emailLabel, sender = null)))

		compose.onNodeWithText(emailLabel, useUnmergedTree = true).performClick()

		assertEquals(listOf("email /inbox/e1"), calls)
		senderControl().assertDoesNotExist()
	}

	@Test
	fun `a stored list keeps the label as the sender control and opens no email`() {
		show(emailRow, isListStored = true)

		senderControl().assertDoesNotExist()
		compose.onNodeWithText(emailLabel, useUnmergedTree = true).performClick()

		compose.onNodeWithText("letters@coastal.example", useUnmergedTree = true).assertExists()
		assertEquals(emptyList<String>(), calls)
	}

	@Test
	fun `a long email label wraps whole beside a full-size sender control at every text size`() {
		show(emailRow)
		for (scale in listOf(0.85f, 1f, 1.3f, 2f)) {
			fontScale = scale
			compose.waitForIdle()
			val label = bounds(emailLabel)
			val control = senderControl().fetchSemanticsNode()
			val target = control.touchBoundsInRoot
			val minimum = with(control.layoutInfo.density) { 48.dp.toPx() }
			assertFalse("cut at scale $scale", isCut(textLayout(emailLabel)))
			assertTrue("the label wraps at scale $scale", textLayout(emailLabel).lineCount > 1)
			assertTrue("target $target at scale $scale", target.width >= minimum && target.height >= minimum)
			assertFalse("overlap at scale $scale", label.overlaps(target))
			assertTrue("inside the row at scale $scale", target.right <= compose.onRoot().fetchSemanticsNode().boundsInRoot.right)
		}
	}

	private fun senderControl() =
		compose.onNodeWithContentDescription("Sender details for $emailLabel")

	private fun isCut(layout: TextLayoutResult): Boolean =
		layout.multiParagraph.didExceedMaxLines ||
			layout.isLineEllipsized(layout.lineCount - 1) ||
			layout.multiParagraph.height > layout.size.height

	private fun bounds(text: String): Rect =
		compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

	private fun textLayout(text: String): TextLayoutResult {
		val node = compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode()
		val layouts = mutableListOf<TextLayoutResult>()
		checkNotNull(node.config[SemanticsActions.GetTextLayoutResult].action)(layouts)
		return layouts.single()
	}
}

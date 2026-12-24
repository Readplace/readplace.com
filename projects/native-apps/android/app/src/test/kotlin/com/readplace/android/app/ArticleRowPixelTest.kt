package com.readplace.android.app

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import com.readplace.android.core.Article
import com.readplace.android.core.ArticleProcessing
import com.readplace.android.core.ArticleSender
import com.readplace.android.core.ArticleVia
import com.readplace.android.core.SirenLink
import com.readplace.android.pixel.Appearance
import com.readplace.android.pixel.PIXEL_DEVICE
import com.readplace.android.pixel.PIXEL_TABLET
import com.readplace.android.pixel.currentPixelDevice
import com.readplace.android.pixel.PixelCheckpoint
import com.readplace.android.pixel.assertMatchesBaseline
import com.readplace.android.pixel.captureLeaf
import com.readplace.android.testing.ComposeHostActivityRule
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
@Config(qualifiers = PIXEL_DEVICE)
class ArticleRowPixelTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()

	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private val unread = Article(
		id = "a1",
		url = "https://example.com/a1",
		title = "A long read about tides",
		siteName = "Example",
		excerpt = "An excerpt long enough to wrap onto a second line in the row so the layout shows its real height.",
		imageUrl = null,
		readTimeLabel = "~6 min read",
		isRead = false,
		savedAt = null,
		actions = emptyList(),
		links = emptyList(),
		readHref = "/queue/a1/view",
		processing = null,
		notice = null,
		contentVersion = null,
	)

	private val fromNewsletter = unread.copy(
		id = "a2",
		siteName = "A publication with a long name",
		originalUrl = "https://example.com/a2",
		via = ArticleVia(label = "via The Weekly Newsletter", sender = ArticleSender(name = "The Weekly", address = "editor@weekly.example")),
		suggestion = "Added by Readplace from Hacker News",
	)

	private val fromEmail = unread.copy(
		id = "a7",
		originalUrl = "https://example.com/a7",
		via = ArticleVia(
			label = "From letters@coastal.example via Inbox Email inbox-ab12cd@read.place",
			sender = ArticleSender(name = "Coastal Notes", address = "letters@coastal.example"),
		),
		sourceEmailLink = SirenLink(rel = listOf("source-email"), href = "/inbox/e1", title = null),
	)

	private val processing = unread.copy(
		id = "a3",
		title = "The Shore at Winter's End",
		excerpt = null,
		readTimeLabel = null,
		readHref = null,
		kindLabel = "Book",
		processing = ArticleProcessing(label = "Preparing your book…", estimate = null, refreshHref = "/queue/a3", refreshAfterSeconds = 5),
	)

	private val failedUpload = unread.copy(
		id = "a4",
		title = "The Shore at Winter's End",
		siteName = null,
		excerpt = null,
		readTimeLabel = null,
		readHref = null,
		kindLabel = "Book",
		notice = "This book is protected by DRM, so Readplace can't open it. Upload a copy without DRM to read it here.",
		uploadAgainLink = SirenLink(rel = listOf("upload-again"), href = "/upload", title = null),
	)

	private val longTitle = unread.copy(
		id = "a5",
		title = "Two walks along a changing shore, and what the winter storms took from the dunes this year",
	)

	private val stored = fromNewsletter.copy(id = "a6", suggestion = null)

	private val read = unread.copy(
		id = "a8",
		isRead = true,
		readTimeLabel = "6 min read",
		savedAt = Instant.parse("2026-11-10T00:00:00Z"),
	)

	private val audio = unread.copy(
		id = "a9",
		title = "The tide tables, read aloud",
		siteName = null,
		excerpt = null,
		readTimeLabel = "47 min listen",
		kindLabel = "Audio · 47 min listen",
		savedAt = Instant.parse("2026-11-10T00:00:00Z"),
	)

	private fun assertRow(article: Article, name: String, appearance: Appearance, fontScale: Float = 1f, isListStored: Boolean = false) {
		val capture = compose.captureLeaf(appearance = appearance) {
			DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale)) {
				ArticleRow(
					article = article,
					clock = Clock.fixed(Instant.parse("2026-11-12T00:00:00Z"), ZoneOffset.UTC),
					processingReceivedAt = null,
					isAvailableOffline = false,
					isListStored = isListStored,
					translations = ResourceTranslations(RuntimeEnvironment.getApplication().resources),
					onOpen = if (article.readHref == null) null else ({}),
					onOpenOriginal = {},
					onRecover = {},
					onOpenEmail = {},
				)
			}
		}
		assertMatchesBaseline(
			checkpoint = PixelCheckpoint(suite = "ArticleRowPixelTest", name = name, appearance = appearance, device = currentPixelDevice()),
			capture = capture,
		)
	}

	private fun assertUnreadRow(appearance: Appearance) = assertRow(unread, "article-row", appearance)

	@Test
	fun `an unread row looks right in light`() = assertUnreadRow(Appearance.Light)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `an unread row looks right in light on a tablet`() = assertUnreadRow(Appearance.Light)

	@Test
	fun `an unread row looks right in dark`() = assertUnreadRow(Appearance.Dark)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `an unread row looks right in dark on a tablet`() = assertUnreadRow(Appearance.Dark)

	@Test
	fun `a newsletter row with its source and sender looks right in light`() = assertRow(fromNewsletter, "article-row-source", Appearance.Light)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `a newsletter row with its source and sender looks right in light on a tablet`() = assertRow(fromNewsletter, "article-row-source", Appearance.Light)

	@Test
	fun `a newsletter row with its source and sender looks right in dark`() = assertRow(fromNewsletter, "article-row-source", Appearance.Dark)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `a newsletter row with its source and sender looks right in dark on a tablet`() = assertRow(fromNewsletter, "article-row-source", Appearance.Dark)

	@Test
	fun `a read row looks right in light`() = assertRow(read, "article-row-read", Appearance.Light)

	@Test
	fun `a read row looks right in dark`() = assertRow(read, "article-row-read", Appearance.Dark)

	@Test
	fun `an audio row looks right in light`() = assertRow(audio, "article-row-audio", Appearance.Light)

	@Test
	fun `an audio row looks right in dark`() = assertRow(audio, "article-row-audio", Appearance.Dark)

	@Test
	fun `a processing row with its kind looks right in light`() = assertRow(processing, "article-row-processing", Appearance.Light)

	@Test
	fun `a processing row with its kind looks right in dark`() = assertRow(processing, "article-row-processing", Appearance.Dark)

	@Test
	fun `a processing row with its kind looks right at large text in light`() = assertRow(processing, "article-row-processing-large-text", Appearance.Light, fontScale = RowTextLimits.LARGE_TEXT_SCALE)

	@Test
	fun `a processing row with its kind looks right at large text in dark`() = assertRow(processing, "article-row-processing-large-text", Appearance.Dark, fontScale = RowTextLimits.LARGE_TEXT_SCALE)

	@Test
	fun `a failed upload with its notice looks right in light`() = assertRow(failedUpload, "article-row-failed-upload", Appearance.Light)

	@Test
	fun `a failed upload with its notice looks right in dark`() = assertRow(failedUpload, "article-row-failed-upload", Appearance.Dark)

	@Test
	fun `a failed upload with its notice looks right at large text in light`() = assertRow(failedUpload, "article-row-failed-upload-large-text", Appearance.Light, fontScale = RowTextLimits.LARGE_TEXT_SCALE)

	@Test
	fun `a failed upload with its notice looks right at large text in dark`() = assertRow(failedUpload, "article-row-failed-upload-large-text", Appearance.Dark, fontScale = RowTextLimits.LARGE_TEXT_SCALE)

	@Test
	fun `a row with a long title looks right in light`() = assertRow(longTitle, "article-row-long-title", Appearance.Light)

	@Test
	fun `a row with a long title looks right in dark`() = assertRow(longTitle, "article-row-long-title", Appearance.Dark)

	@Test
	fun `a row with a long title looks right at large text in light`() = assertRow(longTitle, "article-row-long-title-large-text", Appearance.Light, fontScale = RowTextLimits.LARGE_TEXT_SCALE)

	@Test
	fun `a row with a long title looks right at large text in dark`() = assertRow(longTitle, "article-row-long-title-large-text", Appearance.Dark, fontScale = RowTextLimits.LARGE_TEXT_SCALE)

	@Test
	fun `a row on a stored list looks right in light`() = assertRow(stored, "article-row-stored", Appearance.Light, isListStored = true)

	@Test
	fun `a row on a stored list looks right in dark`() = assertRow(stored, "article-row-stored", Appearance.Dark, isListStored = true)

	@Test
	fun `a row on a stored list looks right at large text in light`() = assertRow(stored, "article-row-stored-large-text", Appearance.Light, fontScale = RowTextLimits.LARGE_TEXT_SCALE, isListStored = true)

	@Test
	fun `a row on a stored list looks right at large text in dark`() = assertRow(stored, "article-row-stored-large-text", Appearance.Dark, fontScale = RowTextLimits.LARGE_TEXT_SCALE, isListStored = true)

	@Test
	fun `a row that opens its source email looks right in light`() = assertRow(fromEmail, "article-row-source-email", Appearance.Light)

	@Test
	fun `a row that opens its source email looks right in dark`() = assertRow(fromEmail, "article-row-source-email", Appearance.Dark)

	@Test
	fun `a row that opens its source email looks right at the largest text in light`() = assertRow(fromEmail, "article-row-source-email-largest-text", Appearance.Light, fontScale = 2f)

	@Test
	fun `a row that opens its source email looks right at the largest text in dark`() = assertRow(fromEmail, "article-row-source-email-largest-text", Appearance.Dark, fontScale = 2f)
}

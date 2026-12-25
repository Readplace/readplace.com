package com.readplace.android.app

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.readplace.android.core.SortChoice
import com.readplace.android.core.SortDirection
import com.readplace.android.pixel.Appearance
import com.readplace.android.pixel.PIXEL_DEVICE
import com.readplace.android.pixel.PIXEL_TABLET
import com.readplace.android.pixel.PixelCheckpoint
import com.readplace.android.pixel.assertMatchesBaseline
import com.readplace.android.pixel.captureLeaf
import com.readplace.android.pixel.currentPixelDevice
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

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = PIXEL_DEVICE)
class ReadlistSearchFieldPixelTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()

	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private val idle = SearchControl(title = "Search articles or sources", text = "", isBusy = false, isEnabled = true)
	private val typed = idle.copy(text = "rust")
	private val clear = ClearControl(title = "Clear search", isBusy = false, isEnabled = true)

	private val list = ReadingListState(
		articles = listOf(sampleArticle("a1")),
		holdsPage = true,
		totalLabel = "1 Saved Article",
		sortChoices = listOf(
			SortChoice(label = "Newest first", direction = SortDirection.Descending, href = "/sample/r9", isCurrent = true),
			SortChoice(label = "Oldest first", direction = SortDirection.Ascending, href = "/sample/r8", isCurrent = false),
		),
		collectionAffordances = emptyList(),
		readerBaseUrl = "https://readplace.test",
	)

	@Composable
	private fun Field(search: SearchControl) {
		ReadlistSearchField(search = search, onType = {}, onSubmit = {}, onClearText = {}, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
	}

	@Composable
	private fun Articles(heightDp: Int) {
		Box(modifier = Modifier.height(heightDp.dp)) {
			ArticleList(
				state = list,
				clock = Clock.fixed(Instant.parse("2026-11-12T00:00:00Z"), ZoneOffset.UTC),
				onOpen = {},
				onOpenOriginal = {},
				onRecover = {},
				onOpenEmail = {},
				onActivate = {},
				onSort = {},
				onLoadMore = {},
				translations = ResourceTranslations(RuntimeEnvironment.getApplication().resources),
				listState = rememberLazyListState(),
			)
		}
	}

	private fun assertPicture(name: String, appearance: Appearance, content: @Composable () -> Unit) {
		val capture = compose.captureLeaf(appearance = appearance) { content() }
		assertMatchesBaseline(
			checkpoint = PixelCheckpoint(suite = "ReadlistSearchFieldPixelTest", name = name, appearance = appearance, device = currentPixelDevice()),
			capture = capture,
		)
	}

	private fun assertField(name: String, appearance: Appearance, search: SearchControl) =
		assertPicture(name, appearance) { Field(search) }

	private fun assertResults(appearance: Appearance) = assertPicture("results", appearance) {
		Column {
			Field(typed)
			Box(modifier = Modifier.padding(horizontal = 16.dp)) { ClearResultsLink(clear = clear, onClear = {}) }
			Articles(heightDp = 240)
		}
	}

	private fun assertNoMatch(appearance: Appearance) = assertPicture("no-match", appearance) {
		Column {
			Field(typed)
			Box(modifier = Modifier.height(320.dp)) { NoMatches(title = "No matching articles", clear = clear, onClear = {}) }
		}
	}

	private fun assertFailed(appearance: Appearance) = assertPicture("failed", appearance) {
		Box {
			Column {
				Field(typed)
				Articles(heightDp = 330)
			}
			ReplacementFailureBanner(onTryAgain = {}, onDismiss = {}, modifier = Modifier.align(Alignment.BottomCenter))
		}
	}

	@Test
	fun `the idle field looks right in light`() = assertField("idle", Appearance.Light, idle)

	@Test
	fun `the idle field looks right in dark`() = assertField("idle", Appearance.Dark, idle)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `the idle field looks right in light on a tablet`() = assertField("idle", Appearance.Light, idle)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `the idle field looks right in dark on a tablet`() = assertField("idle", Appearance.Dark, idle)

	@Test
	fun `typed text with its clear button looks right in light`() = assertField("typed", Appearance.Light, typed)

	@Test
	fun `typed text with its clear button looks right in dark`() = assertField("typed", Appearance.Dark, typed)

	@Test
	fun `a pending search looks right in light`() = assertField("pending", Appearance.Light, typed.copy(isBusy = true))

	@Test
	fun `a pending search looks right in dark`() = assertField("pending", Appearance.Dark, typed.copy(isBusy = true))

	@Test
	fun `the field disabled offline looks right in light`() = assertField("offline", Appearance.Light, typed.copy(isEnabled = false))

	@Test
	fun `the field disabled offline looks right in dark`() = assertField("offline", Appearance.Dark, typed.copy(isEnabled = false))

	@Test
	fun `results look right in light`() = assertResults(Appearance.Light)

	@Test
	fun `results look right in dark`() = assertResults(Appearance.Dark)

	@Test
	fun `no match looks right in light`() = assertNoMatch(Appearance.Light)

	@Test
	fun `no match looks right in dark`() = assertNoMatch(Appearance.Dark)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `no match looks right in light on a tablet`() = assertNoMatch(Appearance.Light)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `no match looks right in dark on a tablet`() = assertNoMatch(Appearance.Dark)

	@Test
	fun `a failed search looks right in light`() = assertFailed(Appearance.Light)

	@Test
	fun `a failed search looks right in dark`() = assertFailed(Appearance.Dark)
}

package com.readplace.android.app

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.LayoutDirection
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.then
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.readplace.android.core.Readlist
import com.readplace.android.core.SharedArticlesDrop
import com.readplace.android.core.SortChoice
import com.readplace.android.core.SortDirection
import com.readplace.android.pixel.Appearance
import com.readplace.android.pixel.PIXEL_DEVICE
import com.readplace.android.pixel.PIXEL_NARROW
import com.readplace.android.pixel.PIXEL_TABLET
import com.readplace.android.pixel.PixelCheckpoint
import com.readplace.android.pixel.assertMatchesBaseline
import com.readplace.android.pixel.captureLeaf
import com.readplace.android.pixel.captureScreen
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

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = PIXEL_DEVICE)
class ReadlistResultsHeaderPixelTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()

	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private val newestFirst = listOf(
		SortChoice(label = "Newest first", direction = SortDirection.Descending, href = "/sample/r9", isCurrent = true),
		SortChoice(label = "Oldest first", direction = SortDirection.Ascending, href = "/sample/r8", isCurrent = false),
	)

	private val oldestFirst = newestFirst.map { it.copy(isCurrent = !it.isCurrent) }

	private val loaded = ReadingListState(
		articles = listOf(sampleArticle("a1"), sampleArticle("a2")),
		holdsPage = true,
		totalLabel = "41 Saved Articles",
		sortChoices = newestFirst,
		collectionAffordances = emptyList(),
		readerBaseUrl = "https://readplace.test",
	)

	private val pending = loaded.copy(pendingReplacement = ListReplacement(href = "/sample/r8", source = ReplacementSource.Sort))

	private val translations get() = ResourceTranslations(RuntimeEnvironment.getApplication().resources)

	@Composable
	private fun ListUnder(state: ReadingListState, heightDp: Int) {
		Box(modifier = Modifier.height(heightDp.dp)) {
			ArticleList(
				state = state,
				clock = Clock.fixed(Instant.parse("2026-11-12T00:00:00Z"), ZoneOffset.UTC),
				onOpen = {},
				onOpenOriginal = {},
				onRecover = {},
				onOpenEmail = {},
				onActivate = {},
				onSort = {},
				onLoadMore = {},
				translations = translations,
				listState = rememberLazyListState(),
			)
		}
	}

	private fun assertPicture(
		name: String,
		appearance: Appearance,
		fontScale: Float = 1f,
		direction: LayoutDirection = LayoutDirection.Ltr,
		content: @Composable () -> Unit,
	) {
		val capture = compose.captureLeaf(appearance = appearance) {
			DeviceConfigurationOverride(
				DeviceConfigurationOverride.FontScale(fontScale) then DeviceConfigurationOverride.LayoutDirection(direction),
				content = content,
			)
		}
		assertMatchesBaseline(
			checkpoint = PixelCheckpoint(suite = "ReadlistResultsHeaderPixelTest", name = name, appearance = appearance, device = currentPixelDevice()),
			capture = capture,
		)
	}

	private fun assertList(
		name: String,
		appearance: Appearance,
		state: ReadingListState = loaded,
		fontScale: Float = 1f,
		direction: LayoutDirection = LayoutDirection.Ltr,
	) = assertPicture(name, appearance, fontScale, direction) { ListUnder(state = state, heightDp = 380) }

	private fun assertFailure(appearance: Appearance) = assertPicture("failed", appearance) {
		Box {
			ListUnder(state = loaded, heightDp = 460)
			ReplacementFailureBanner(onTryAgain = {}, onDismiss = {}, modifier = Modifier.align(Alignment.BottomCenter))
		}
	}

	private fun assertUnderTheOtherRows(appearance: Appearance) = assertPicture("under-other-rows", appearance) {
		Column {
			SharedArticlesDropRow(
				drop = checkNotNull(
					SharedArticlesDrop.of(
						Readlist(label = "Weekend", href = "/queue?readlist=weekend", isCurrent = true),
						mainlineHref = "/queue",
						tickedHrefs = setOf("/queue?readlist=weekend"),
					),
				),
				translations = translations,
				onToggle = {},
				onExplain = {},
			)
			OfflineDownloadRow(
				status = OfflineDownloadStatus.Running(OfflineDownloadProgress(completed = 3, total = 12)),
				translations = translations,
				onDismiss = {},
				onContinue = {},
			)
			ListUnder(state = loaded, heightDp = 380)
		}
	}

	private fun assertSortMenuOpen(appearance: Appearance) {
		val capture = compose.captureScreen(
			appearance = appearance,
			act = { compose.onNodeWithContentDescription("Sort order").performClick() },
		) { ListUnder(state = loaded, heightDp = 640) }
		assertMatchesBaseline(
			checkpoint = PixelCheckpoint(suite = "ReadlistResultsHeaderPixelTest", name = "sort-menu-open", appearance = appearance, device = currentPixelDevice()),
			capture = capture,
		)
	}

	@Test
	fun `the open sort menu looks right in light`() = assertSortMenuOpen(Appearance.Light)

	@Test
	fun `the open sort menu looks right in dark`() = assertSortMenuOpen(Appearance.Dark)

	@Test
	fun `the header above the list looks right in light`() = assertList("newest-first", Appearance.Light)

	@Test
	fun `the header above the list looks right in dark`() = assertList("newest-first", Appearance.Dark)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `the header above the list looks right in light on a tablet`() = assertList("newest-first", Appearance.Light)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `the header above the list looks right in dark on a tablet`() = assertList("newest-first", Appearance.Dark)

	@Test
	fun `oldest first looks right in light`() = assertList("oldest-first", Appearance.Light, loaded.copy(sortChoices = oldestFirst))

	@Test
	fun `oldest first looks right in dark`() = assertList("oldest-first", Appearance.Dark, loaded.copy(sortChoices = oldestFirst))

	@Test
	fun `a pending sort looks right in light`() = assertList("pending", Appearance.Light, pending)

	@Test
	fun `a pending sort looks right in dark`() = assertList("pending", Appearance.Dark, pending)

	@Test
	fun `a failed choice with the old list kept looks right in light`() = assertFailure(Appearance.Light)

	@Test
	fun `a failed choice with the old list kept looks right in dark`() = assertFailure(Appearance.Dark)

	@Test
	fun `one article below the header looks right in light`() =
		assertList("one-article", Appearance.Light, loaded.copy(articles = listOf(sampleArticle("a1")), totalLabel = "1 Saved Article"))

	@Test
	fun `one article below the header looks right in dark`() =
		assertList("one-article", Appearance.Dark, loaded.copy(articles = listOf(sampleArticle("a1")), totalLabel = "1 Saved Article"))

	@Test
	fun `the header under the other rows looks right in light`() = assertUnderTheOtherRows(Appearance.Light)

	@Test
	fun `the header under the other rows looks right in dark`() = assertUnderTheOtherRows(Appearance.Dark)

	private fun assertCountHidden(appearance: Appearance) =
		assertList("count-hidden", appearance, loaded.copy(totalLabel = "9999+ Saved Articles"), fontScale = 1.3f)

	@Test
	@Config(qualifiers = PIXEL_NARROW)
	fun `a narrow header with its count hidden looks right in light`() = assertCountHidden(Appearance.Light)

	@Test
	@Config(qualifiers = PIXEL_NARROW)
	fun `a narrow header with its count hidden looks right in dark`() = assertCountHidden(Appearance.Dark)

	@Test
	fun `the header at the largest text looks right in light`() = assertList("largest-text", Appearance.Light, fontScale = 2f)

	@Test
	fun `the header at the largest text looks right in dark`() = assertList("largest-text", Appearance.Dark, fontScale = 2f)

	@Test
	fun `the header right to left looks right in light`() = assertList("right-to-left", Appearance.Light, direction = LayoutDirection.Rtl)

	@Test
	fun `the header right to left looks right in dark`() = assertList("right-to-left", Appearance.Dark, direction = LayoutDirection.Rtl)
}

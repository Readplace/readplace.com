package com.readplace.android.app

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.heightIn
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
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
class ReadlistFilterSheetPixelTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()

	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private val idle = FiltersControl(title = "Filters", isApplied = false, isBusy = false, isEnabled = true)
	private val applied = idle.copy(title = "Filters (2)", isApplied = true)

	private fun assertPicture(name: String, appearance: Appearance, fontScale: Float = 1f, content: @Composable () -> Unit) {
		val capture = compose.captureLeaf(appearance = appearance) {
			DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale), content = content)
		}
		assertMatchesBaseline(
			checkpoint = PixelCheckpoint(suite = "ReadlistFilterSheetPixelTest", name = name, appearance = appearance, device = currentPixelDevice()),
			capture = capture,
		)
	}

	private fun assertButton(name: String, appearance: Appearance, filters: FiltersControl) = assertPicture(name, appearance) {
		val search = SearchControl(title = "Search articles or sources", text = "", isBusy = false, isEnabled = filters.isEnabled)
		FindArticlesRow(
			search = { placed -> ReadlistSearchField(search = search, onType = {}, onSubmit = {}, onClearText = {}, modifier = placed) },
			filters = { placed -> FiltersButton(filters = filters, onOpen = {}, modifier = placed) },
		)
	}

	private fun assertSheet(name: String, appearance: Appearance, fontScale: Float = 1f) = assertPicture(name, appearance, fontScale) {
		Column(modifier = Modifier.heightIn(max = 600.dp)) {
			FilterSheetContents(
				draft = sampleFilters(ticked = setOf("under-5", "week")),
				clearTitle = "Clear filters",
				canApply = true,
				onToggle = { _, _ -> },
				onClear = {},
				onApply = {},
			)
		}
	}

	private fun assertSheetOverList(appearance: Appearance) {
		val list = ReadingListState(
			articles = listOf(sampleArticle("a1"), sampleArticle("a2"), sampleArticle("a3")),
			holdsPage = true,
			totalLabel = "41 Saved Articles",
			collectionAffordances = emptyList(),
			readerBaseUrl = "https://readplace.test",
		)
		val capture = compose.captureScreen(appearance = appearance, act = {}) {
			Box(modifier = Modifier.height(640.dp)) {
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
			ReadlistFilterSheet(
				draft = sampleFilters(ticked = setOf("under-5", "week")),
				clearTitle = "Clear filters",
				canApply = true,
				onDismiss = {},
				onToggle = { _, _ -> },
				onClear = {},
				onApply = {},
			)
		}
		assertMatchesBaseline(
			checkpoint = PixelCheckpoint(suite = "ReadlistFilterSheetPixelTest", name = "sheet-over-list", appearance = appearance, device = currentPixelDevice()),
			capture = capture,
		)
	}

	@Test
	fun `the sheet over the list looks right in light`() = assertSheetOverList(Appearance.Light)

	@Test
	fun `the sheet over the list looks right in dark`() = assertSheetOverList(Appearance.Dark)

	@Test
	fun `the button with nothing applied looks right in light`() = assertButton("button-idle", Appearance.Light, idle)

	@Test
	fun `the button with nothing applied looks right in dark`() = assertButton("button-idle", Appearance.Dark, idle)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `the button with nothing applied looks right in light on a tablet`() = assertButton("button-idle", Appearance.Light, idle)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `the button with nothing applied looks right in dark on a tablet`() = assertButton("button-idle", Appearance.Dark, idle)

	@Test
	fun `the button with two applied looks right in light`() = assertButton("button-applied", Appearance.Light, applied)

	@Test
	fun `the button with two applied looks right in dark`() = assertButton("button-applied", Appearance.Dark, applied)

	@Test
	fun `a pending filter looks right in light`() = assertButton("button-pending", Appearance.Light, applied.copy(isBusy = true))

	@Test
	fun `a pending filter looks right in dark`() = assertButton("button-pending", Appearance.Dark, applied.copy(isBusy = true))

	@Test
	fun `the button disabled offline looks right in light`() = assertButton("button-offline", Appearance.Light, applied.copy(isEnabled = false))

	@Test
	fun `the button disabled offline looks right in dark`() = assertButton("button-offline", Appearance.Dark, applied.copy(isEnabled = false))

	@Test
	fun `the sheet with two choices looks right in light`() = assertSheet("sheet", Appearance.Light)

	@Test
	fun `the sheet with two choices looks right in dark`() = assertSheet("sheet", Appearance.Dark)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `the sheet with two choices looks right in light on a tablet`() = assertSheet("sheet", Appearance.Light)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `the sheet with two choices looks right in dark on a tablet`() = assertSheet("sheet", Appearance.Dark)

	@Test
	@Config(qualifiers = PIXEL_NARROW)
	fun `the sheet at the largest text looks right in light`() = assertSheet("sheet-largest-text", Appearance.Light, fontScale = 2f)

	@Test
	@Config(qualifiers = PIXEL_NARROW)
	fun `the sheet at the largest text looks right in dark`() = assertSheet("sheet-largest-text", Appearance.Dark, fontScale = 2f)
}

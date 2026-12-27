package com.readplace.android.app

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import com.readplace.android.pixel.Appearance
import com.readplace.android.pixel.PIXEL_DEVICE
import com.readplace.android.pixel.PIXEL_NARROW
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
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = PIXEL_DEVICE)
class ListenBarPixelTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()

	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private val speaking = ListenBarLine.Controls(
		words = "Reading aloud",
		pageLabel = null,
		middle = ListenMiddle.PAUSE,
		canSkip = true,
		isAnnounced = false,
	)
	private val preparing = speaking.copy(words = "Preparing…")
	private val paused = speaking.copy(words = "Paused", pageLabel = "Page 2 of 9", middle = ListenMiddle.PLAY)
	private val finished = speaking.copy(words = "Finished", middle = ListenMiddle.AGAIN, canSkip = false, isAnnounced = true)
	private val noVoice = ListenBarLine.Failure(words = "No German voice on this device. Add one in its settings, then try again.")
	private val stopped = ListenBarLine.Failure(words = "The voice stopped.")

	private fun assertBar(name: String, appearance: Appearance, line: ListenBarLine, fontScale: Float = 1f) {
		val capture = compose.captureLeaf(appearance = appearance) {
			DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale)) {
				ListenBar(line = line, onBack = {}, onPlay = {}, onPause = {}, onForward = {}, onClose = {})
			}
		}
		assertMatchesBaseline(PixelCheckpoint(suite = "ListenBarPixelTest", name = name, appearance = appearance, device = currentPixelDevice()), capture)
	}

	@Test
	fun `preparing light`() = assertBar("preparing", Appearance.Light, preparing)

	@Test
	fun `preparing dark`() = assertBar("preparing", Appearance.Dark, preparing)

	@Test
	fun `speaking light`() = assertBar("speaking", Appearance.Light, speaking)

	@Test
	fun `speaking dark`() = assertBar("speaking", Appearance.Dark, speaking)

	@Test
	fun `paused on a page light`() = assertBar("paused", Appearance.Light, paused)

	@Test
	fun `paused on a page dark`() = assertBar("paused", Appearance.Dark, paused)

	@Test
	fun `finished light`() = assertBar("finished", Appearance.Light, finished)

	@Test
	fun `finished dark`() = assertBar("finished", Appearance.Dark, finished)

	@Test
	fun `no voice light`() = assertBar("no-voice", Appearance.Light, noVoice)

	@Test
	fun `no voice dark`() = assertBar("no-voice", Appearance.Dark, noVoice)

	@Test
	fun `stopped light`() = assertBar("stopped", Appearance.Light, stopped)

	@Test
	fun `stopped dark`() = assertBar("stopped", Appearance.Dark, stopped)

	@Test
	fun `speaking at large text light`() = assertBar("speaking-large-text", Appearance.Light, speaking, fontScale = 1.3f)

	@Test
	fun `speaking at large text dark`() = assertBar("speaking-large-text", Appearance.Dark, speaking, fontScale = 1.3f)

	@Test
	@Config(qualifiers = PIXEL_NARROW)
	fun `speaking on a narrow phone light`() = assertBar("speaking", Appearance.Light, speaking)

	@Test
	@Config(qualifiers = PIXEL_NARROW)
	fun `speaking on a narrow phone dark`() = assertBar("speaking", Appearance.Dark, speaking)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `speaking on a tablet light`() = assertBar("speaking", Appearance.Light, speaking)

	@Test
	@Config(qualifiers = PIXEL_TABLET)
	fun `speaking on a tablet dark`() = assertBar("speaking", Appearance.Dark, speaking)
}

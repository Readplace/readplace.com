package com.readplace.android.app

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import com.readplace.android.core.SirenLink
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.pixel.Appearance
import com.readplace.android.pixel.PIXEL_DEVICE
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

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = PIXEL_DEVICE)
class MediaUploadRowPixelTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()

	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private val running = MediaUploadLine.Running(
		id = MediaUploadId("running"),
		fileName = "The Complete Recordings of a Very Long Lecture Series on Tides, Part 12 (final cut).m4a",
		text = "Uploading — 40% complete",
		fraction = 0.4f,
	)
	private val waiting = listOf("Dune.epub", "talk.mp3").map {
		MediaUploadLine.Running(id = MediaUploadId(it), fileName = it, text = "Waiting to upload", fraction = 0f)
	}
	private val saved = MediaUploadLine.Saved(id = MediaUploadId("saved"), fileName = "Dune.epub", text = "Saved", open = null)
	private val openable = saved.copy(
		id = MediaUploadId("openable"),
		fileName = running.fileName,
		open = SirenLink(rel = listOf("related"), href = "/queue/abc/view", title = "Open it"),
	)
	private val refused = MediaUploadLine.Failed(
		id = MediaUploadId("refused"),
		fileName = "talk.mp3",
		text = "Couldn't upload talk.mp3\nYou've used your 20 minutes of transcript for today. It resets at 00:00 UTC.",
		canRetry = true,
	)
	private val unreadable = MediaUploadLine.Failed(
		id = MediaUploadId("unreadable"),
		fileName = "lecture.mp4",
		text = "Couldn't upload lecture.mp4\nReadplace couldn't finish this upload. Add the file again.",
		canRetry = false,
	)

	private fun assertRows(name: String, appearance: Appearance, lines: List<MediaUploadLine>) {
		val capture = compose.captureLeaf(appearance = appearance) {
			Column { MediaUploadRows(lines = lines, onDismiss = {}, onTryAgain = {}, onOpen = { _, _ -> }) }
		}
		assertMatchesBaseline(PixelCheckpoint(suite = "MediaUploadRowPixelTest", name = name, appearance = appearance, device = currentPixelDevice()), capture)
	}

	@Test
	fun `running upload light`() = assertRows("running", Appearance.Light, listOf(running) + waiting)

	@Test
	fun `running upload dark`() = assertRows("running", Appearance.Dark, listOf(running) + waiting)

	@Test
	fun `settled uploads light`() = assertRows("settled", Appearance.Light, listOf(saved, refused, unreadable))

	@Test
	fun `settled uploads dark`() = assertRows("settled", Appearance.Dark, listOf(saved, refused, unreadable))

	@Test
	fun `saved upload with a link light`() = assertRows("saved-with-link", Appearance.Light, listOf(openable, saved))

	@Test
	fun `saved upload with a link dark`() = assertRows("saved-with-link", Appearance.Dark, listOf(openable, saved))
}

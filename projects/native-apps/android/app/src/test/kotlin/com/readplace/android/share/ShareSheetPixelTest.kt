package com.readplace.android.share

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.readplace.android.app.MediaUploadLine
import com.readplace.android.app.ResourceTranslations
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
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = PIXEL_DEVICE)
class ShareSheetPixelTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()

	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private val translations = ResourceTranslations(RuntimeEnvironment.getApplication().resources)
	private val longName = "The Complete Recordings of a Very Long Lecture Series on Tides, Part 12 (final cut).m4a"

	private fun assertSheet(name: String, appearance: Appearance, fontScale: Float = 1f, configure: ShareSheetState.() -> Unit) {
		val sheet = ShareSheetState(initialStatus = "").apply(configure)
		val capture = compose.captureLeaf(appearance = appearance) {
			Scaled(fontScale) {
				Box(Modifier.height(420.dp)) {
					ShareSheet(sheet = sheet, translations = translations, onDismiss = {}, onEnded = {}, onDismissFile = {}, onTryAgain = {})
				}
			}
		}
		assertMatchesBaseline(PixelCheckpoint(suite = "ShareSheetPixelTest", name = name, appearance = appearance, device = currentPixelDevice()), capture)
	}

	@Composable
	private fun Scaled(fontScale: Float, content: @Composable () -> Unit) {
		val density = LocalDensity.current
		CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale), content = content)
	}

	private fun uploading(appearance: Appearance, fontScale: Float = 1f, name: String = "file-uploading") =
		assertSheet(name, appearance, fontScale) { file = SharedFileView.Uploading(fileName = longName, percent = 40) }

	private fun saved(appearance: Appearance) =
		assertSheet("file-saved", appearance) {
			file = SharedFileView.Ended(
				ShareStatusPresentation(
					message = "Saved to Readplace",
					subtitle = "Dune.epub",
					icon = ShareStatusIcon.CHECKMARK,
					tone = ShareStatusTone.SUCCESS,
				),
				item = null,
			)
		}

	private fun refused(appearance: Appearance) =
		assertSheet("file-refused", appearance) {
			file = SharedFileView.Ended(
				ShareStatusPresentation(
					message = "You've used your 20 minutes of transcript for today. It resets at 00:00 UTC.",
					subtitle = null,
					icon = ShareStatusIcon.WARNING_TRIANGLE,
					tone = ShareStatusTone.WARNING,
				),
				item = null,
			)
		}

	private fun oneAccepted(appearance: Appearance) =
		assertSheet("one-accepted-file", appearance) {
			file = SharedFileView.Several(
				count = 1,
				lines = listOf(
					MediaUploadLine.Running(id = MediaUploadId("b"), fileName = "Dune.epub", text = "Waiting to upload", fraction = 0f),
					MediaUploadLine.Failed(
						id = MediaUploadId("c"),
						fileName = "photo.png",
						text = "Couldn't upload photo.png\nThat file type isn't supported.",
						canRetry = false,
					),
				),
			)
		}

	private fun severalSaved(appearance: Appearance) =
		assertSheet("several-files-saved", appearance) {
			file = SharedFileView.Several(
				count = null,
				lines = listOf("Dune.epub", "talk.mp3").map {
					MediaUploadLine.Saved(
						id = MediaUploadId(it),
						fileName = it,
						text = "Saved",
						open = SirenLink(rel = listOf("related"), href = "/queue/$it/view", title = "Open it"),
					)
				},
			)
		}

	private fun several(appearance: Appearance) =
		assertSheet("several-files", appearance) {
			file = SharedFileView.Several(
				count = 2,
				lines = listOf(
					MediaUploadLine.Running(id = MediaUploadId("a"), fileName = longName, text = "Uploading — 40% complete", fraction = 0.4f),
					MediaUploadLine.Running(id = MediaUploadId("b"), fileName = "Dune.epub", text = "Waiting to upload", fraction = 0f),
					MediaUploadLine.Failed(
						id = MediaUploadId("c"),
						fileName = "photo.png",
						text = "Couldn't upload photo.png\nThat file type isn't supported.",
						canRetry = false,
					),
				),
			)
		}

	private fun pdfNeedsLink(appearance: Appearance) =
		assertSheet("pdf-needs-link", appearance) { outcome = SaveSharedOutcome.PdfNeedsLink }

	@Test fun `uploading light`() = uploading(Appearance.Light)

	@Test fun `uploading dark`() = uploading(Appearance.Dark)

	@Test fun `uploading at font scale 2 light`() = uploading(Appearance.Light, fontScale = 2f, name = "file-uploading-font-2")

	@Test fun `uploading at font scale 2 dark`() = uploading(Appearance.Dark, fontScale = 2f, name = "file-uploading-font-2")

	@Test fun `saved light`() = saved(Appearance.Light)

	@Test fun `saved dark`() = saved(Appearance.Dark)

	@Test fun `refused light`() = refused(Appearance.Light)

	@Test fun `refused dark`() = refused(Appearance.Dark)

	@Test fun `several files light`() = several(Appearance.Light)

	@Test fun `several files dark`() = several(Appearance.Dark)

	@Test fun `one accepted file among several light`() = oneAccepted(Appearance.Light)

	@Test fun `one accepted file among several dark`() = oneAccepted(Appearance.Dark)

	@Test fun `several saved files light`() = severalSaved(Appearance.Light)

	@Test fun `several saved files dark`() = severalSaved(Appearance.Dark)

	@Test fun `pdf needs link light`() = pdfNeedsLink(Appearance.Light)

	@Test fun `pdf needs link dark`() = pdfNeedsLink(Appearance.Dark)
}

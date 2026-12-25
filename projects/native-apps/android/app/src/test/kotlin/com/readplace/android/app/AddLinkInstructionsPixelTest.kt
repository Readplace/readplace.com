package com.readplace.android.app

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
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
class AddLinkInstructionsPixelTest {
	@get:Rule(order = 0) val host = ComposeHostActivityRule()

	@get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

	private fun assertFallback(name: String, appearance: Appearance, onUploadFile: (() -> Unit)?) {
		val capture = compose.captureLeaf(appearance = appearance) {
			Surface(modifier = Modifier.height(420.dp), color = MaterialTheme.colorScheme.surface) {
				AddLinkFallback(onClose = {}, onUploadFile = onUploadFile)
			}
		}
		assertMatchesBaseline(
			PixelCheckpoint(suite = "AddLinkInstructionsPixelTest", name = name, appearance = appearance, device = currentPixelDevice()),
			capture,
		)
	}

	@Test
	fun `the fallback offers a file upload light`() = assertFallback("upload-a-file", Appearance.Light) {}

	@Test
	fun `the fallback offers a file upload dark`() = assertFallback("upload-a-file", Appearance.Dark) {}

	@Test
	fun `the fallback without an upload link light`() = assertFallback("no-upload-link", Appearance.Light, onUploadFile = null)
}

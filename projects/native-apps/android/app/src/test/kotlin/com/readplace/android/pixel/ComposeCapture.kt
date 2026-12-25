package com.readplace.android.pixel

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.compose.ui.test.onNodeWithTag
import com.readplace.android.app.LocalBrandColors
import com.readplace.android.app.ReadplaceTheme
import org.junit.Assert.fail
import org.robolectric.RuntimeEnvironment
import org.robolectric.util.ReflectionHelpers
import java.io.File
import kotlin.math.roundToInt

const val PIXEL_DEVICE = "w360dp-h640dp-mdpi"

const val PIXEL_NARROW = "w320dp-h640dp-mdpi"

const val PIXEL_TABLET = "w600dp-h961dp-tvdpi"

fun currentPixelDevice(): PixelDevice {
	val widthDp = RuntimeEnvironment.getApplication().resources.configuration.screenWidthDp
	return PixelDevice.entries.single { it.widthDp == widthDp }
}

private const val LEAF_TAG = "pixel-leaf"

fun AndroidComposeTestRule<*, ComponentActivity>.captureLeaf(
	appearance: Appearance,
	leaf: @Composable BoxScope.() -> Unit,
): PixelBitmap {
	setContent {
		ReadplaceTheme(darkTheme = appearance == Appearance.Dark) {
			Box(Modifier.fillMaxWidth().background(LocalBrandColors.current.surface).testTag(LEAF_TAG)) { leaf() }
		}
	}
	waitForIdle()
	val bounds = onNodeWithTag(LEAF_TAG).fetchSemanticsNode().boundsInRoot
	val content = activity.findViewById<View>(android.R.id.content)
	val window = Bitmap.createBitmap(content.width, content.height, Bitmap.Config.ARGB_8888)
	content.draw(Canvas(window))
	val width = bounds.width.roundToInt()
	val height = bounds.height.roundToInt()
	val argb = IntArray(width * height)
	window.getPixels(argb, 0, width, bounds.left.roundToInt(), bounds.top.roundToInt(), width, height)
	return PixelBitmap(width = width, height = height, argb = argb)
}

fun AndroidComposeTestRule<*, ComponentActivity>.captureScreen(
	appearance: Appearance,
	act: () -> Unit,
	content: @Composable () -> Unit,
): PixelBitmap {
	setContent {
		ReadplaceTheme(darkTheme = appearance == Appearance.Dark) {
			Box(Modifier.fillMaxSize().background(LocalBrandColors.current.surface)) { content() }
		}
	}
	waitForIdle()
	act()
	waitForIdle()
	val windows = ReflectionHelpers.getField<List<View>>(
		ReflectionHelpers.callStaticMethod<Any>(Class.forName("android.view.WindowManagerGlobal"), "getInstance"),
		"mViews",
	).filter { it.isShown }
	val screen = activity.window.decorView
	val bitmap = Bitmap.createBitmap(screen.width, screen.height, Bitmap.Config.ARGB_8888)
	val canvas = Canvas(bitmap)
	val origin = IntArray(2)
	for (window in windows) {
		window.getLocationOnScreen(origin)
		canvas.save()
		canvas.translate(origin[0].toFloat(), origin[1].toFloat())
		window.draw(canvas)
		canvas.restore()
	}
	val argb = IntArray(bitmap.width * bitmap.height)
	bitmap.getPixels(argb, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
	return PixelBitmap(width = bitmap.width, height = bitmap.height, argb = argb)
}

fun assertMatchesBaseline(checkpoint: PixelCheckpoint, capture: PixelBitmap) {
	val baselines = PixelBaselines(
		baselineDir = File(checkNotNull(System.getProperty("readplace.pixel.baselines"))),
		failureDir = File(checkNotNull(System.getProperty("readplace.pixel.failures"))),
		isRecording = System.getProperty("readplace.pixel.record") != null,
		tolerance = PIXEL_TOLERANCE,
	)
	when (val outcome = baselines.settle(checkpoint, capture)) {
		CheckpointOutcome.Verified -> Unit
		CheckpointOutcome.Flat -> fail(
			"${checkpoint.relativePath}: the capture is a single colour, so nothing was drawn. " +
				"A pixel test needs @GraphicsMode(GraphicsMode.Mode.NATIVE)",
		)
		is CheckpointOutcome.Recorded -> fail(
			"recorded ${outcome.file}. A recording run never passes: open the picture at full size, " +
				"commit it, then run make test without RECORD_SNAPSHOTS",
		)
		is CheckpointOutcome.MissingBaseline -> fail(
			"no committed picture ${outcome.file}. Record with: make test RECORD_SNAPSHOTS=1",
		)
		is CheckpointOutcome.Mismatch -> fail("${checkpoint.relativePath}: ${describe(outcome.verdict)}; the capture is at ${outcome.actualFile}")
	}
}

private fun describe(verdict: PixelVerdict): String = when (verdict) {
	PixelVerdict.Match -> "matched"
	is PixelVerdict.SizeMismatch ->
		"the picture is ${verdict.expectedWidth}x${verdict.expectedHeight} but the leaf now draws " +
			"${verdict.actualWidth}x${verdict.actualHeight}"
	is PixelVerdict.TooManyDiffering ->
		"${verdict.differing} of ${verdict.total} pixels differ (differing=${verdict.differing}, " +
			"total=${verdict.total}, smallestPassingThreshold=${verdict.smallestPassingThreshold})"
}

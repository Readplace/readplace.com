package com.readplace.android.share

import android.content.Intent
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 30, 36])
class ShareIntentReaderTest {
	private val reader = ShareIntentReader(RuntimeEnvironment.getApplication().contentResolver)

	@Test
	fun `reads the stream of a single share`() {
		val intent = Intent(Intent.ACTION_SEND)
			.setType("text/plain")
			.putExtra(Intent.EXTRA_STREAM, Uri.parse("https://example.com/one"))

		assertEquals(listOf("https://example.com/one"), reader.read(intent).items.first().urls)
	}

	@Test
	fun `reads every stream of a multiple share`() {
		val intent = Intent(Intent.ACTION_SEND_MULTIPLE)
			.setType("text/plain")
			.putParcelableArrayListExtra(
				Intent.EXTRA_STREAM,
				arrayListOf(Uri.parse("https://example.com/one"), Uri.parse("https://example.com/two")),
			)

		assertEquals(
			listOf("https://example.com/one", "https://example.com/two"),
			reader.read(intent).items.first().urls,
		)
	}
}

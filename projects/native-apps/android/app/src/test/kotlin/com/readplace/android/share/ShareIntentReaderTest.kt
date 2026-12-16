package com.readplace.android.share

import android.content.Intent
import android.net.Uri
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [30])
class ShareIntentReaderTest {
	private val reader = ShareIntentReader(RuntimeEnvironment.getApplication().contentResolver)

	@Test
	fun `a text share is read on Android 11`() {
		val intent = Intent(Intent.ACTION_SEND).apply {
			type = "text/plain"
			putExtra(Intent.EXTRA_TEXT, "https://example.com/story")
		}

		val shared = ShareExtractor.extract(reader.read(intent))

		assertEquals("https://example.com/story", shared?.url)
	}

	@Test
	fun `a single PDF share is read on Android 11`() {
		val intent = Intent(Intent.ACTION_SEND).apply {
			type = "application/pdf"
			putExtra(Intent.EXTRA_STREAM, Uri.parse("content://com.example.files/doc/1"))
		}

		val items = reader.read(intent)

		assertEquals(1, items.items.first().pdfs.size)
	}
}

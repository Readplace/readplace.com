package com.readplace.android.share

import android.content.Intent
import android.net.Uri
import com.readplace.android.core.media.SharedFileFacts
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [30])
class ShareIntentReaderTest {
	private val described = mutableMapOf<String, SharedFileFacts>()
	private val reader = ShareIntentReader(RuntimeEnvironment.getApplication().contentResolver) { uri ->
		described[uri] ?: throw SecurityException("no grant")
	}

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

	@Test
	fun `a shared book is read as a file to upload, named and sized by its provider`() {
		val uri = "content://com.example.files/book/1"
		described[uri] = SharedFileFacts(displayName = "Dune", mimeType = "application/epub+zip", byteLength = 5_000)
		val intent = Intent(Intent.ACTION_SEND).apply {
			type = "application/epub+zip"
			putExtra(Intent.EXTRA_STREAM, Uri.parse(uri))
		}

		val shared = ShareExtractor.extract(reader.read(intent))

		assertEquals(SharedMediaFile(uri = uri, name = "Dune.epub", byteLength = 5_000), shared?.mediaFile)
		assertEquals(null, shared?.url)
	}

	@Test
	fun `a stream whose provider refuses to describe it is not a file to upload`() {
		val intent = Intent(Intent.ACTION_SEND).apply {
			type = "audio/mpeg"
			putExtra(Intent.EXTRA_STREAM, Uri.parse("content://com.example.files/revoked"))
		}

		assertEquals(null, ShareExtractor.extract(reader.read(intent)))
	}
}

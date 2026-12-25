package com.readplace.android.share

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import com.readplace.android.core.media.SharedFileFacts
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 30, 36])
class ShareIntentReaderTest {
	private val described = mutableMapOf<String, SharedFileFacts>()
	private val reader = ShareIntentReader(RuntimeEnvironment.getApplication().contentResolver) { uri ->
		described[uri] ?: throw SecurityException("no grant")
	}

	@Test
	fun `a text share is read`() {
		val intent = Intent(Intent.ACTION_SEND).apply {
			type = "text/plain"
			putExtra(Intent.EXTRA_TEXT, "https://example.com/story")
		}

		val shared = ShareExtractor.extract(reader.read(intent))

		assertEquals("https://example.com/story", shared?.url)
	}

	@Test
	fun `a single PDF share is read`() {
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

		assertEquals(listOf(SharedMediaFile(uri = uri, name = "Dune.epub", byteLength = 5_000)), shared?.mediaFiles)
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

	private fun shareOf(vararg uris: String): Intent {
		val streams = ArrayList(uris.map(Uri::parse))
		return Intent(Intent.ACTION_SEND_MULTIPLE).apply {
			type = "*/*"
			putParcelableArrayListExtra(Intent.EXTRA_STREAM, streams)
			clipData = ClipData("files", arrayOf("*/*"), ClipData.Item(streams.first())).apply {
				streams.drop(1).forEach { addItem(ClipData.Item(it)) }
			}
		}
	}

	private val book = "content://com.example.files/book"
	private val picture = "content://com.example.files/picture"
	private val report = "content://com.example.files/report"

	private fun describeFiles() {
		described[book] = SharedFileFacts(displayName = "Dune.epub", mimeType = "application/epub+zip", byteLength = 5_000)
		described[picture] = SharedFileFacts(displayName = "photo.png", mimeType = "image/png", byteLength = 10)
		described[report] = SharedFileFacts(displayName = "report.pdf", mimeType = "application/pdf", byteLength = 20)
	}

	@Test
	fun `a file that is in the stream and in the clip is read once`() {
		describeFiles()

		val shared = ShareExtractor.extract(reader.read(shareOf(book, book)))

		assertEquals(listOf(SharedMediaFile(uri = book, name = "Dune.epub", byteLength = 5_000)), shared?.mediaFiles)
	}

	@Test
	fun `every file shared with a book is one to upload, in order, whatever its type`() {
		describeFiles()
		val unreadable = "content://com.example.files/revoked.mp3"

		val shared = ShareExtractor.extract(reader.read(shareOf(picture, book, report, unreadable)))

		assertEquals(
			listOf(
				SharedMediaFile(uri = picture, name = "photo.png", byteLength = 10),
				SharedMediaFile(uri = book, name = "Dune.epub", byteLength = 5_000),
				SharedMediaFile(uri = report, name = "report.pdf", byteLength = 20),
				SharedMediaFile(uri = unreadable, name = "revoked.mp3", byteLength = null),
			),
			shared?.mediaFiles,
		)
		assertEquals(null, shared?.pdf)
	}

	@Test
	fun `files shared without a book, audio or video among them are not uploads`() {
		describeFiles()

		assertEquals(null, ShareExtractor.extract(reader.read(shareOf(picture))))
	}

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

package com.readplace.android.media

import android.content.ContentProvider
import android.content.ContentValues
import android.content.res.AssetFileDescriptor
import android.database.Cursor
import android.database.MatrixCursor
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.shadows.ShadowMediaMetadataRetriever
import org.robolectric.shadows.util.DataSource
import java.io.File
import java.io.FileNotFoundException

@RunWith(RobolectricTestRunner::class)
class SharedFileSourceTest {
	@get:Rule
	val folder = TemporaryFolder()

	/** Serves one file per path, with the columns a test chooses to report. */
	class FilesProvider : ContentProvider() {
		data class Entry(val file: File?, val name: String?, val size: Long?, val type: String?, val reportsRow: Boolean = true)

		override fun onCreate(): Boolean = true

		override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? {
			val entry = entries[uri.path] ?: return null
			val cursor = MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE))
			if (entry.reportsRow) cursor.addRow(arrayOf<Any?>(entry.name, entry.size))
			return cursor
		}

		override fun getType(uri: Uri): String? = entries[uri.path]?.type

		override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
			val file = entries[uri.path]?.file ?: throw FileNotFoundException(uri.toString())
			return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
		}

		override fun openAssetFile(uri: Uri, mode: String): AssetFileDescriptor =
			AssetFileDescriptor(openFile(uri, mode), 0, AssetFileDescriptor.UNKNOWN_LENGTH)

		override fun insert(uri: Uri, values: ContentValues?): Uri? = null

		override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

		override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

		companion object {
			val entries = mutableMapOf<String, Entry>()
		}
	}

	private val authority = "com.example.files"
	private val context = RuntimeEnvironment.getApplication()
	private val source = SharedFileSource(context)

	private fun serve(path: String, entry: FilesProvider.Entry): String {
		FilesProvider.entries[path] = entry
		Robolectric.setupContentProvider(FilesProvider::class.java, authority)
		return "content://$authority$path"
	}

	private fun file(bytes: Int): File = folder.newFile().apply { writeBytes(ByteArray(bytes) { 7 }) }

	@Test
	fun `reads the provider's name, size and type`() {
		val uri = serve("/book", FilesProvider.Entry(file(12), name = "Dune.epub", size = 12, type = "application/epub+zip"))

		val facts = source.facts(uri)

		assertEquals("Dune.epub", facts.displayName)
		assertEquals(12L, facts.byteLength)
		assertEquals("application/epub+zip", facts.mimeType)
		assertEquals(12L, source.byteLength(uri))
		assertEquals(12, source.open(uri).use { it.readBytes().size })
	}

	@Test
	fun `a provider that reports no size is measured through its file descriptor`() {
		val uri = serve("/talk", FilesProvider.Entry(file(30), name = null, size = null, type = null))

		assertNull(source.facts(uri).displayName)
		assertNull(source.facts(uri).byteLength)
		assertEquals(30L, source.byteLength(uri))
	}

	@Test
	fun `a provider with no row says nothing`() {
		val uri = serve("/empty", FilesProvider.Entry(file(1), name = "x", size = 1, type = null, reportsRow = false))

		assertEquals(null, source.facts(uri).displayName)
	}

	@Test
	fun `a missing file has no length and cannot be opened`() {
		val uri = serve("/gone", FilesProvider.Entry(file = null, name = "gone.mp3", size = null, type = "audio/mpeg"))

		assertNull(source.byteLength(uri))
		try {
			source.open(uri)
			fail("a missing file must not open")
		} catch (_: FileNotFoundException) {
		}
	}

	@Test
	fun `reads a recording's duration, and none when it cannot`() {
		val uri = serve("/clip", FilesProvider.Entry(file(4), name = "clip.mp4", size = 4, type = "video/mp4"))
		val unreadable = serve("/broken", FilesProvider.Entry(file(4), name = "broken.mp4", size = 4, type = "video/mp4"))
		ShadowMediaMetadataRetriever.addMetadata(
			DataSource.toDataSource(context, Uri.parse(uri)),
			MediaMetadataRetriever.METADATA_KEY_DURATION,
			"1250600",
		)
		ShadowMediaMetadataRetriever.addException(
			DataSource.toDataSource(context, Uri.parse(unreadable)),
			IllegalArgumentException("not media"),
		)

		assertEquals(1250.6, source.durationSeconds(uri)!!, 0.0001)
		assertNull(source.durationSeconds(unreadable))
	}
}

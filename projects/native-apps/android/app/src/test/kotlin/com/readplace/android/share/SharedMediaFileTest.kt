package com.readplace.android.share

import com.readplace.android.core.media.SharedFileFacts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SharedMediaFileTest {
	private fun nameOf(displayName: String?, type: String?): String? =
		SharedMediaFile.of(uri = "content://files/doc/7", displayName = displayName, mimeType = type, byteLength = 5)?.name

	@Test
	fun `each offered type is media`() {
		for (type in SharedMediaFile.MEDIA_TYPES) {
			assertEquals(type, "x.bin", nameOf("x.bin", type))
		}
	}

	@Test
	fun `a supported extension is media whatever the type says`() {
		assertEquals("Dune.EPUB", nameOf("Dune.EPUB", "application/octet-stream"))
		assertEquals("talk.m4a", nameOf("talk.m4a", null))
	}

	@Test
	fun `another type with another extension is not media`() {
		assertNull(nameOf("photo.png", "image/png"))
		assertNull(nameOf("song.flac", "audio/flac"))
	}

	@Test
	fun `a name with no extension gets one only from an exact type`() {
		assertEquals("Dune.epub", nameOf("Dune", "application/epub+zip"))
		assertEquals("memo.m4a", nameOf("memo", "audio/mp4"))
		assertEquals("memo.m4a", nameOf("memo", "audio/x-m4a"))
		assertEquals("memo.m4a", nameOf("memo", "AUDIO/M4A"))
		assertEquals("clip.mp4", nameOf("clip", "video/mp4"))
		assertEquals("memo", nameOf("memo", "audio/mpeg"))
		assertEquals("memo", nameOf("memo", "audio/mp4a-latm"))
	}

	@Test
	fun `a missing name falls back to the URI's last segment`() {
		assertEquals("7.mp4", nameOf(null, "video/mp4"))
		assertEquals("7.mp4", nameOf("  ", "video/mp4"))
		assertEquals("file.mp4", SharedMediaFile.of("content://files/", displayName = null, mimeType = "video/mp4", byteLength = null)?.name)
	}

	@Test
	fun `a file stream is not media`() {
		assertNull(SharedMediaFile.of(uri = "file:///data/data/com.readplace.app/files/a.epub", displayName = "a.epub", mimeType = "application/epub+zip", byteLength = 1))
	}

	@Test
	fun `the size is carried as given`() {
		assertEquals(5L, SharedMediaFile.of("content://f/a", "a.mp3", null, byteLength = 5)?.byteLength)
		assertNull(SharedMediaFile.of("content://f/a", "a.mp3", null, byteLength = null)?.byteLength)
	}

	@Test
	fun `an M4V or M4B file is a media file by type or by extension`() {
		assertEquals("clip.bin", nameOf("clip.bin", "video/x-m4v"))
		assertEquals("book.bin", nameOf("book.bin", "audio/x-m4b"))
		assertEquals("book.bin", nameOf("book.bin", "audio/m4b"))
		assertEquals("clip.M4V", nameOf("clip.M4V", "application/octet-stream"))
		assertEquals("book.m4b", nameOf("book.m4b", null))
	}

	@Test
	fun `a nameless M4V or M4B file gets its own extension`() {
		assertEquals("clip.m4v", nameOf("clip", "video/x-m4v"))
		assertEquals("book.m4b", nameOf("book", "audio/x-m4b"))
		assertEquals("book.m4b", nameOf("book", "audio/m4b"))
	}

	@Test
	fun `a picked file keeps its name whatever its type`() {
		assertEquals(
			SharedMediaFile(uri = "content://files/photo", name = "photo.png", byteLength = 10),
			SharedMediaFile.described("content://files/photo") { SharedFileFacts("photo.png", "image/png", 10) },
		)
		assertEquals(
			"memo.m4a",
			SharedMediaFile.described("content://files/memo") { SharedFileFacts("memo", "audio/mp4", null) }.name,
		)
	}

	@Test
	fun `a picked file its provider will not describe is still kept`() {
		for (refusal in listOf(SecurityException("no grant"), IllegalArgumentException("gone"))) {
			assertEquals(
				SharedMediaFile(uri = "content://files/a.mp3", name = "a.mp3", byteLength = null),
				SharedMediaFile.described("content://files/a.mp3") { throw refusal },
			)
		}
	}
}

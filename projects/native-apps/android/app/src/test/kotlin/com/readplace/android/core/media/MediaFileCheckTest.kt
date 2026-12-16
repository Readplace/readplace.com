package com.readplace.android.core.media

import com.readplace.android.core.MediaUploadDecoding
import com.readplace.android.core.UploadEntry
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MediaFileCheckTest {
	private val entry: UploadEntry = MediaUploadDecoding.entry(Json.parseToJsonElement(MediaUploadFixtures.entry()))!!
	private val megabyte = 1024L * 1024

	@Test
	fun `a listed extension within its kind's ceiling goes on`() {
		assertNull(MediaFileCheck.refusal(entry, "Dune.epub", 10 * megabyte, durationSeconds = null))
		assertNull(MediaFileCheck.refusal(entry, "talk.m4a", 256 * megabyte, durationSeconds = 60.0))
	}

	@Test
	fun `extensions match without regard to case`() {
		assertNull(MediaFileCheck.refusal(entry, "DUNE.EPUB", 1, durationSeconds = null))
	}

	@Test
	fun `a listed extension over its own kind's ceiling is refused with that kind's description`() {
		assertEquals(
			MediaRefusal.TooLarge("Audio: MP3 or M4A, up to 256 MB."),
			MediaFileCheck.refusal(entry, "long.mp3", 300 * megabyte, durationSeconds = null),
		)
	}

	@Test
	fun `an extension no kind lists is refused as an unsupported type`() {
		assertEquals(
			MediaRefusal.UnsupportedType(listOf("Book: EPUB, up to 200 MB.", "Audio: MP3 or M4A, up to 256 MB.", "Video: MP4, up to 2 GB.")),
			MediaFileCheck.refusal(entry, "holiday.MOV", 10, durationSeconds = null),
		)
	}

	@Test
	fun `a name with no extension goes on when it fits the largest ceiling`() {
		assertNull(MediaFileCheck.refusal(entry, "recording", 1024 * megabyte, durationSeconds = null))
		assertEquals(
			MediaRefusal.TooLarge("Video: MP4, up to 2 GB."),
			MediaFileCheck.refusal(entry, "recording", 3L * 1024 * megabyte, durationSeconds = null),
		)
	}

	@Test
	fun `an empty file is refused`() {
		assertEquals(MediaRefusal.Empty, MediaFileCheck.refusal(entry, "Dune.epub", 0, durationSeconds = null))
	}

	@Test
	fun `a recording longer than the allowance, rounded to the nearest second, is refused`() {
		assertNull(MediaFileCheck.refusal(entry, "talk.mp3", 10, durationSeconds = 1250.4))
		assertEquals(
			MediaRefusal.TooLong(MediaUploadFixtures.ALLOWANCE),
			MediaFileCheck.refusal(entry, "talk.mp3", 10, durationSeconds = 1250.6),
		)
		assertEquals(
			MediaRefusal.TooLong(MediaUploadFixtures.ALLOWANCE),
			MediaFileCheck.refusal(entry, "clip", 10, durationSeconds = 4000.0),
		)
	}

	@Test
	fun `an unreadable duration, an absent allowance number or a book goes on`() {
		val withoutNumber = entry.copy(transcriptAllowanceSeconds = null)

		assertNull(MediaFileCheck.refusal(entry, "talk.mp3", 10, durationSeconds = null))
		assertNull(MediaFileCheck.refusal(withoutNumber, "talk.mp3", 10, durationSeconds = 9999.0))
		assertNull(MediaFileCheck.refusal(entry, "Dune.epub", 10, durationSeconds = 9999.0))
	}

	@Test
	fun `an entry with no kinds refuses everything`() {
		assertEquals(
			MediaRefusal.UnsupportedType(emptyList()),
			MediaFileCheck.refusal(entry.copy(kinds = emptyList()), "recording", 10, durationSeconds = null),
		)
	}

	@Test
	fun `the extension is the text from the last dot`() {
		assertEquals(".epub", MediaFileCheck.extensionOf("a.b.epub"))
		assertNull(MediaFileCheck.extensionOf(".hidden"))
		assertNull(MediaFileCheck.extensionOf("trailing."))
		assertNull(MediaFileCheck.extensionOf("none"))
	}
}

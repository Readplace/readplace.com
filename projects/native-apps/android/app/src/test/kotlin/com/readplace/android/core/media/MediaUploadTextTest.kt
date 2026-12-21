package com.readplace.android.core.media

import com.readplace.android.core.EnUsTranslations
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MediaUploadTextTest {
	private fun record(byteLength: Long?) =
		MediaUploadRecord(
			id = MediaUploadId("u1"),
			jobId = 7_300_000,
			uri = "content://files/1",
			fileName = "Dune.epub",
			byteLength = byteLength,
			createdAt = 0,
		)

	private fun size(bytes: Long) = MediaUploadText.size(bytes, EnUsTranslations)

	@Test
	fun `sizes are binary multiples rounded down, as the server labels its limits`() {
		assertEquals("0 KB", size(0))
		assertEquals("1 KB", size(1))
		assertEquals("640 KB", size(640L * 1024 + 1023))
		assertEquals("999 KB", size(1000L * 1024 - 1))
		assertEquals("0 MB", size(1000L * 1024))
		assertEquals("200 MB", size(200L * 1024 * 1024))
		assertEquals("256 MB", size(256L * 1024 * 1024))
		assertEquals("999 MB", size(1000L * 1024 * 1024 - 1))
		assertEquals("0.9 GB", size(1000L * 1024 * 1024))
		assertEquals("1.3 GB", size(1_503_238_553))
		assertEquals("1.4 GB", size(1_503_238_554))
		assertEquals("2 GB", size(2L * 1024 * 1024 * 1024))
	}

	@Test
	fun `progress is a whole percent of a known length, rounded down`() {
		assertEquals(40, MediaUploadText.percent(record(1000), sentBytes = 409))
		assertEquals(0, MediaUploadText.percent(record(1000), sentBytes = null))
		assertEquals(100, MediaUploadText.percent(record(1000), sentBytes = 1200))
		assertNull(MediaUploadText.percent(record(null), sentBytes = 400))
		assertNull(MediaUploadText.percent(record(0), sentBytes = 0))
	}

	@Test
	fun `sizes read sent of total, and nothing when the total is unknown`() {
		assertEquals("20 MB of 48 MB", MediaUploadText.sizes(record(48L * 1024 * 1024), 20L * 1024 * 1024, EnUsTranslations))
		assertEquals("0 KB of 48 MB", MediaUploadText.sizes(record(48L * 1024 * 1024), null, EnUsTranslations))
		assertNull(MediaUploadText.sizes(record(null), 400, EnUsTranslations))
	}

	@Test
	fun `each failure has its reason, with the server's words where it sent them`() {
		fun reason(failure: MediaUploadFailure, detail: String? = null) = MediaUploadText.reason(failure, detail, EnUsTranslations)

		assertEquals("This book could not be read.", reason(MediaUploadFailure.SERVER_REFUSED, "This book could not be read."))
		assertEquals("Readplace didn't accept this file.", reason(MediaUploadFailure.SERVER_REFUSED))
		assertEquals("Readplace couldn't finish this upload. Share the file again.", reason(MediaUploadFailure.SHARE_AGAIN))
		assertEquals("Your session expired. Sign in to Readplace and share the file again.", reason(MediaUploadFailure.SIGN_IN_AGAIN))
		assertEquals(
			"Readplace couldn't confirm this upload. The file may already be in your readlist, so check there before you share it again.",
			reason(MediaUploadFailure.MAY_ALREADY_BE_SAVED),
		)
		assertEquals(
			"That file type isn't supported.\nBook: EPUB, up to 200 MB.\nVideo: MP4, up to 2 GB.",
			reason(MediaUploadFailure.UNSUPPORTED_TYPE, "Book: EPUB, up to 200 MB.\nVideo: MP4, up to 2 GB."),
		)
		assertEquals("That file type isn't supported.", reason(MediaUploadFailure.UNSUPPORTED_TYPE, ""))
		assertEquals("That file is too large. The limit is 2 GB.", reason(MediaUploadFailure.TOO_LARGE, "2 GB"))
		assertEquals("Readplace didn't accept this file.", reason(MediaUploadFailure.TOO_LARGE))
		assertEquals("This file is empty, so there's nothing to save.", reason(MediaUploadFailure.EMPTY))
		assertEquals(
			"This file is longer than your daily transcript allowance. Split it into shorter parts and share them one at a time.\n" +
				"Audio files get a timestamped transcript, up to 20 minutes a day.",
			reason(MediaUploadFailure.TOO_LONG, "Audio files get a timestamped transcript, up to 20 minutes a day."),
		)
		assertEquals("Readplace isn't taking file uploads right now. Share the file again later.", reason(MediaUploadFailure.NO_UPLOAD_LINK))
		assertEquals("Readplace couldn't open this file. Share it again from the app it's in.", reason(MediaUploadFailure.FILE_UNREADABLE))
	}
}

package com.readplace.android.media

import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.media.MediaUploadFailure
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadRecord
import org.junit.Assert.assertEquals
import org.junit.Test

class MediaUploadNoticeTest {
	private fun record(
		phase: MediaUploadPhase,
		failure: MediaUploadFailure? = null,
		detail: String? = null,
		byteLength: Long? = 48L * 1024 * 1024,
	) = MediaUploadRecord(
		id = MediaUploadId("u1"),
		jobId = 7_300_000,
		uri = "content://files/1",
		fileName = "Dune.epub",
		byteLength = byteLength,
		phase = phase,
		failure = failure,
		detail = detail,
		createdAt = 0,
	)

	private fun notice(record: MediaUploadRecord, sent: Long? = null) = MediaUploadNotice.of(record, sent, EnUsTranslations)

	@Test
	fun `a started upload is preparing, with a moving bar`() {
		assertEquals(
			MediaUploadNotice("Uploading Dune.epub", "Preparing…", subText = null, percent = null, ongoing = true),
			notice(record(MediaUploadPhase.WAITING)),
		)
	}

	@Test
	fun `a sending upload shows its percent and sizes`() {
		assertEquals(
			MediaUploadNotice("Uploading Dune.epub", "41% complete", subText = "20 MB of 48 MB", percent = 41, ongoing = true),
			notice(record(MediaUploadPhase.SENDING), sent = 20L * 1024 * 1024),
		)
	}

	@Test
	fun `a sending upload of unknown length keeps a moving bar`() {
		assertEquals(
			MediaUploadNotice("Uploading Dune.epub", "Preparing…", subText = null, percent = null, ongoing = true),
			notice(record(MediaUploadPhase.SENDING, byteLength = null), sent = 400),
		)
	}

	@Test
	fun `a confirming upload is saving`() {
		assertEquals(
			MediaUploadNotice("Uploading Dune.epub", "Saving…", subText = null, percent = null, ongoing = true),
			notice(record(MediaUploadPhase.CONFIRMING)),
		)
	}

	@Test
	fun `a saved upload names the file`() {
		assertEquals(
			MediaUploadNotice("Saved to Readplace", "Dune.epub", subText = null, percent = null, ongoing = false),
			notice(record(MediaUploadPhase.DONE)),
		)
	}

	@Test
	fun `a failed upload names the file and gives the reason`() {
		assertEquals(
			MediaUploadNotice("Couldn't upload Dune.epub", "This book could not be read.", subText = null, percent = null, ongoing = false),
			notice(record(MediaUploadPhase.FAILED, MediaUploadFailure.SERVER_REFUSED, "This book could not be read.")),
		)
		assertEquals("Readplace couldn't finish this upload. Share the file again.", notice(record(MediaUploadPhase.FAILED)).text)
	}
}

package com.readplace.android.app

import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.SirenLink
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.media.MediaUploadFailure
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadRecord
import com.readplace.android.core.media.MediaUploadSnapshot
import org.junit.Assert.assertEquals
import org.junit.Test

class MediaUploadStatusTest {
	private fun record(
		id: String,
		phase: MediaUploadPhase,
		name: String = "$id.mp3",
		byteLength: Long? = 100 * MIB,
		failure: MediaUploadFailure? = null,
		detail: String? = null,
		canRetry: Boolean = false,
	) = MediaUploadRecord(
		id = MediaUploadId(id),
		jobId = id.hashCode(),
		uri = "content://files/$id",
		fileName = name,
		byteLength = byteLength,
		phase = phase,
		failure = failure,
		detail = detail,
		canRetry = canRetry,
		createdAt = 0,
	)

	private fun lines(vararg records: MediaUploadRecord, sent: Map<String, Long> = emptyMap()) =
		MediaUploadStatus.lines(
			MediaUploadSnapshot(records = records.toList(), sent = sent.mapKeys { MediaUploadId(it.key) }),
			EnUsTranslations,
		)

	private fun running(line: MediaUploadLine) = line as MediaUploadLine.Running

	@Test
	fun `no records show nothing`() {
		assertEquals(emptyList<MediaUploadLine>(), lines())
	}

	@Test
	fun `a waiting upload shows an empty bar`() {
		val line = running(lines(record("a", MediaUploadPhase.WAITING)).single())
		assertEquals("a.mp3", line.fileName)
		assertEquals("Waiting to upload", line.text)
		assertEquals(0f, line.fraction)
	}

	@Test
	fun `a sending upload shows its whole percent`() {
		val line = running(lines(record("a", MediaUploadPhase.SENDING), sent = mapOf("a" to 40 * MIB + 1)).single())
		assertEquals("Uploading — 40% complete", line.text)
		assertEquals(0.4f, line.fraction)
	}

	@Test
	fun `a sending upload of unknown length is preparing`() {
		val line = running(lines(record("a", MediaUploadPhase.SENDING, byteLength = null)).single())
		assertEquals("Preparing…", line.text)
		assertEquals(0f, line.fraction)
	}

	@Test
	fun `a confirming upload shows a full bar`() {
		val line = running(lines(record("a", MediaUploadPhase.CONFIRMING)).single())
		assertEquals("Saving…", line.text)
		assertEquals(1f, line.fraction)
	}

	@Test
	fun `every running upload has its own row`() {
		val shown = lines(
			record("a", MediaUploadPhase.SENDING),
			record("b", MediaUploadPhase.WAITING),
			record("c", MediaUploadPhase.WAITING),
			sent = mapOf("a" to 40 * MIB),
		)
		assertEquals(listOf("a.mp3", "b.mp3", "c.mp3"), shown.map { it.fileName })
		assertEquals(listOf("Uploading — 40% complete", "Waiting to upload", "Waiting to upload"), shown.map { running(it).text })
	}

	@Test
	fun `a saved upload says so`() {
		assertEquals(
			listOf(MediaUploadLine.Saved(MediaUploadId("a"), "a.mp3", "Saved", open = null)),
			lines(record("a", MediaUploadPhase.DONE)),
		)
	}

	@Test
	fun `a saved upload with a link offers it with the server's title`() {
		val saved = record("a", MediaUploadPhase.DONE).copy(openTitle = "Open it", openHref = "/queue/abc/view")
		assertEquals(
			listOf(
				MediaUploadLine.Saved(
					MediaUploadId("a"),
					"a.mp3",
					"Saved",
					open = SirenLink(rel = listOf("related"), href = "/queue/abc/view", title = "Open it"),
				),
			),
			lines(saved),
		)
	}

	@Test
	fun `a failed upload names the file and gives the reason, with any served lines`() {
		val refused = record(
			"a",
			MediaUploadPhase.FAILED,
			failure = MediaUploadFailure.SERVER_REFUSED,
			detail = "You've used your 20 minutes of transcript for today.",
			canRetry = true,
		)
		val tooLong = record("b", MediaUploadPhase.FAILED, failure = MediaUploadFailure.TOO_LONG, detail = "You can upload 20 minutes a day.")
		assertEquals(
			listOf(
				MediaUploadLine.Failed(
					MediaUploadId("a"),
					"a.mp3",
					"Couldn't upload a.mp3\nYou've used your 20 minutes of transcript for today.",
					canRetry = true,
				),
				MediaUploadLine.Failed(
					MediaUploadId("b"),
					"b.mp3",
					"Couldn't upload b.mp3\n${EnUsTranslations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_TOO_LONG)}\nYou can upload 20 minutes a day.",
					canRetry = false,
				),
			),
			lines(refused, tooLong),
		)
	}

	@Test
	fun `the running upload comes before the settled ones`() {
		val shown = lines(record("done", MediaUploadPhase.DONE), record("now", MediaUploadPhase.WAITING))
		assertEquals(listOf("now.mp3", "done.mp3"), shown.map { it.fileName })
	}

	private companion object {
		const val MIB = 1024L * 1024L
	}
}

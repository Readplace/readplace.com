package com.readplace.android.core.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MediaUploadRetryTest {
	@get:Rule
	val folder = TemporaryFolder()

	private val store by lazy { MediaUploadStore(folder.root) }
	private val scheduled = mutableListOf<MediaUploadId>()

	private fun retry(accepts: Boolean = true) = MediaUploadRetry(store) { id ->
		scheduled += id
		accepts
	}

	private fun failed(staged: Boolean, canRetry: Boolean = true): MediaUploadRecord {
		val record = store.create(uri = "content://files/book", fileName = "Dune.epub", byteLength = 5_000, readlists = emptySet(), now = 1)
		return checkNotNull(
			store.update(record.id) {
				it.copy(
					phase = MediaUploadPhase.FAILED,
					scheduled = true,
					selfHref = if (staged) "/upload/u1" else null,
					confirmHref = if (staged) "/upload/u1/received" else null,
					confirmMethod = if (staged) "POST" else null,
					failure = MediaUploadFailure.SERVER_REFUSED,
					detail = "You've used your 20 minutes of transcript for today.",
					canRetry = canRetry,
					jobRuns = 5,
				)
			},
		)
	}

	@Test
	fun `a staged upload is confirmed again and nothing else`() {
		val record = failed(staged = true)

		retry().tryAgain(record.id)

		val ready = checkNotNull(store.get(record.id))
		assertEquals(MediaUploadPhase.CONFIRMING, ready.phase)
		assertEquals(true, ready.retryConfirmOnly)
		assertEquals(0, ready.jobRuns)
		assertNull(ready.failure)
		assertNull(ready.detail)
		assertEquals(false, ready.canRetry)
		assertEquals(listOf(record.id), scheduled)
	}

	@Test
	fun `an upload that was never staged starts again from the beginning`() {
		val record = failed(staged = false)

		retry().tryAgain(record.id)

		val ready = checkNotNull(store.get(record.id))
		assertEquals(MediaUploadPhase.WAITING, ready.phase)
		assertEquals(false, ready.retryConfirmOnly)
	}

	@Test
	fun `a failure that cannot be retried, or a record that is not failed, is left alone`() {
		val final = failed(staged = true, canRetry = false)
		val running = store.create(uri = "content://files/talk", fileName = "talk.mp3", byteLength = 10, readlists = emptySet(), now = 2)
		val missing = MediaUploadId("missing")

		retry().tryAgain(final.id)
		retry().tryAgain(running.id)
		retry().tryAgain(missing)

		assertEquals(final, store.get(final.id))
		assertEquals(running, store.get(running.id))
		assertEquals(emptyList<MediaUploadId>(), scheduled)
	}

	@Test
	fun `work the system refuses leaves the failure as it was`() {
		val record = failed(staged = true)

		retry(accepts = false).tryAgain(record.id)

		assertEquals(record, store.get(record.id))
	}
}

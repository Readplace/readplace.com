package com.readplace.android.media

import android.app.NotificationManager
import android.app.job.JobParameters
import android.os.Looper
import com.readplace.android.app.MediaUploads
import com.readplace.android.core.media.MediaUploadPhase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadow.api.Shadow
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
class MediaUploadJobServiceTest {
	private val application = RuntimeEnvironment.getApplication()
	private val store get() = MediaUploads.of(application).store

	@Before
	fun forgetEarlierUploads() {
		store.purgeAll()
	}

	private fun params(jobId: Int): JobParameters =
		Shadow.newInstanceOf(JobParameters::class.java).also { ReflectionHelpers.setField(it, "jobId", jobId) }

	@Test
	fun `a job runs its upload, posts how it ended and finishes without a reschedule`() {
		val created = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		val done = checkNotNull(store.update(created.id) { it.copy(phase = MediaUploadPhase.DONE) })
		val service = Robolectric.buildService(MediaUploadJobService::class.java).create().get()

		assertTrue(service.onStartJob(params(done.jobId)))

		val shadow = shadowOf(service)
		assertTrue(shadow.isJobFinished)
		assertFalse(shadow.isRescheduleNeeded)
		val manager = application.getSystemService(NotificationManager::class.java)
		assertEquals("Saved to Readplace", shadowOf(shadowOf(manager).getNotification(-done.jobId)).contentTitle)
		assertTrue("a stopped job runs again", service.onStopJob(params(done.jobId)))
		service.onDestroy()
	}

	@Test
	fun `a job whose record is gone does nothing`() {
		val service = Robolectric.buildService(MediaUploadJobService::class.java).create().get()

		assertFalse(service.onStartJob(params(7_399_999)))
	}

	private fun idleUntil(done: () -> Boolean) {
		repeat(500) {
			if (done()) return
			shadowOf(Looper.getMainLooper()).idle()
			Thread.sleep(10)
		}
		throw AssertionError("the run never finished")
	}

	@Test
	fun `a job shows the upload's progress while it runs, and stops a signed-out run untouched`() {
		val record = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		val service = Robolectric.buildService(MediaUploadJobService::class.java).create().get()

		assertTrue(service.onStartJob(params(record.jobId)))
		idleUntil { shadowOf(service).isJobFinished }

		assertFalse(shadowOf(service).isRescheduleNeeded)
		assertEquals(record, store.get(record.id))
	}

	@Test
	fun `a job that finds its upload held by another run asks to be started again`() {
		val record = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		store.claim(record.id)
		val service = Robolectric.buildService(MediaUploadJobService::class.java).create().get()

		assertTrue(service.onStartJob(params(record.jobId)))
		idleUntil { shadowOf(service).isJobFinished }

		assertTrue(shadowOf(service).isRescheduleNeeded)
	}
}

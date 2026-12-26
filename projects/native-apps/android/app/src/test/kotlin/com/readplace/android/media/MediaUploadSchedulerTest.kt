package com.readplace.android.media

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class MediaUploadSchedulerTest {
	@get:Rule
	val folder = TemporaryFolder()

	private val application = RuntimeEnvironment.getApplication()
	private val store by lazy { MediaUploadStore(folder.root) }
	private val scheduler by lazy { MediaUploadScheduler(application, store) }
	private val jobs: JobScheduler get() = application.getSystemService(JobScheduler::class.java)

	private fun newRecord() = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 5_000, readlists = emptySet(), now = 0)

	@Test
	fun `from API 34 an upload is a user-initiated job that carries the file's read grant`() {
		val record = newRecord()

		assertTrue(scheduler.schedule(record.id))

		val job = checkNotNull(jobs.getPendingJob(record.jobId))
		assertEquals(ComponentName(application, MediaUploadJobService::class.java), job.service)
		assertTrue(job.isUserInitiated)
		assertEquals(JobInfo.NETWORK_TYPE_ANY, job.networkType)
		assertEquals(5_000L, job.estimatedNetworkUploadBytes)
		assertFalse(job.isPersisted)
		assertEquals(Uri.parse("content://files/1"), job.clipData?.getItemAt(0)?.uri)
		assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, job.clipGrantFlags)
		assertEquals(true, store.get(record.id)?.scheduled)
		assertTrue(scheduler.hasLiveHost(checkNotNull(store.get(record.id))))
	}

	@Test
	fun `a job the system refuses leaves the record unscheduled for its caller`() {
		val record = newRecord()
		shadowOf(jobs).failOnJob(record.jobId)

		assertFalse(scheduler.schedule(record.id))

		assertEquals(record, store.get(record.id))
	}

	@Test
	fun `nothing is scheduled for a record that is gone`() {
		assertFalse(scheduler.schedule(MediaUploadId("gone")))
		assertTrue(jobs.allPendingJobs.isEmpty())
	}

	@Test
	fun `stopping the hosts cancels every upload job`() {
		val record = newRecord()
		scheduler.schedule(record.id)

		scheduler.stopAll()

		assertNull(jobs.getPendingJob(record.jobId))
		assertFalse(scheduler.hasLiveHost(record))
	}

	@Test
	@Config(sdk = [30])
	fun `before API 34 an upload is a foreground service that carries the file's read grant`() {
		val record = newRecord()

		assertTrue(scheduler.schedule(record.id))

		val started = checkNotNull(shadowOf(application).nextStartedService)
		assertEquals(ComponentName(application, MediaUploadForegroundService::class.java), started.component)
		assertEquals(record.id.raw, started.getStringExtra(MediaUploadScheduler.EXTRA_UPLOAD_ID))
		assertEquals(Uri.parse("content://files/1"), started.clipData?.getItemAt(0)?.uri)
		assertTrue(started.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
		assertTrue(store.isClaimed(record.id))
		assertEquals(true, store.get(record.id)?.scheduled)
		assertTrue(scheduler.hasLiveHost(record))
	}

	@Test
	@Config(sdk = [30])
	fun `before API 34 an upload already being run is not started twice`() {
		val record = newRecord()
		store.claim(record.id)

		assertFalse(scheduler.schedule(record.id))

		assertNull(shadowOf(application).nextStartedService)
	}

	@Test
	@Config(sdk = [30])
	fun `before API 34 stopping the hosts stops the service`() {
		scheduler.stopAll()

		assertNotNull(shadowOf(application).nextStoppedService)
	}

	private fun confirmOnly() = checkNotNull(store.update(newRecord().id) { it.copy(retryConfirmOnly = true) })

	@Test
	fun `from API 34 a retry that only confirms asks for no read grant`() {
		val record = confirmOnly()

		assertTrue(scheduler.schedule(record.id))

		assertNull(checkNotNull(jobs.getPendingJob(record.jobId)).clipData)
	}

	@Test
	@Config(sdk = [30])
	fun `before API 34 a retry that only confirms asks for no read grant`() {
		val record = confirmOnly()

		assertTrue(scheduler.schedule(record.id))

		val started = checkNotNull(shadowOf(application).nextStartedService)
		assertNull(started.clipData)
		assertEquals(0, started.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION)
	}

	@Test
	@Config(sdk = [30])
	fun `before API 34 an upload the service hosts between runs still has a live host`() {
		val record = newRecord()
		store.host(record.id)

		assertTrue(scheduler.hasLiveHost(record))
		store.unhost(record.id)
		assertFalse(scheduler.hasLiveHost(record))
	}
}

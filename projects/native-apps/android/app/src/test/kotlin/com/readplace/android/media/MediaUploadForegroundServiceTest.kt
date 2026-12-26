package com.readplace.android.media

import android.app.NotificationManager
import android.app.Service
import android.content.Intent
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
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [30])
class MediaUploadForegroundServiceTest {
	private val application = RuntimeEnvironment.getApplication()
	private val store get() = MediaUploads.of(application).store

	@Before
	fun forgetEarlierUploads() {
		store.purgeAll()
	}

	private fun intentFor(raw: String) =
		Intent(application, MediaUploadForegroundService::class.java).putExtra(MediaUploadScheduler.EXTRA_UPLOAD_ID, raw)

	@Test
	fun `the service runs in the foreground, posts how the upload ended and stops`() {
		val created = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		val done = checkNotNull(store.update(created.id) { it.copy(phase = MediaUploadPhase.DONE) })
		store.claim(done.id)
		val controller = Robolectric.buildService(MediaUploadForegroundService::class.java, intentFor(done.id.raw)).create()

		assertEquals(Service.START_NOT_STICKY, controller.get().onStartCommand(intentFor(done.id.raw), 0, 1))

		val shadow = shadowOf(controller.get())
		assertEquals(done.jobId, shadow.lastForegroundNotificationId)
		assertTrue(shadow.isForegroundStopped)
		assertTrue(shadow.isStoppedBySelf)
		assertFalse("the run released the scheduler's claim", store.isClaimed(done.id))
		assertFalse(store.isHosted(done.id))
		val manager = application.getSystemService(NotificationManager::class.java)
		assertEquals("Saved to Readplace", shadowOf(shadowOf(manager).getNotification(-done.jobId)).contentTitle)
		controller.destroy()
	}

	@Test
	fun `a start for an upload that is gone releases its claim and stops`() {
		val created = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		store.claim(created.id)
		store.delete(created.id)
		val service = Robolectric.buildService(MediaUploadForegroundService::class.java).create().get()

		assertEquals(Service.START_NOT_STICKY, service.onStartCommand(intentFor(created.id.raw), 0, 1))
		service.onStartCommand(null, 0, 2)

		assertFalse(store.isClaimed(created.id))
		assertEquals("a foreground start must reach the foreground, even to stop", Int.MAX_VALUE, shadowOf(service).lastForegroundNotificationId)
		assertTrue(shadowOf(service).isStoppedBySelf)
		assertEquals(null, service.onBind(null))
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
	fun `the service shows the upload's progress while it runs, and stops after a signed-out run`() {
		val record = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		store.claim(record.id)
		val service = Robolectric.buildService(MediaUploadForegroundService::class.java).create().get()

		service.onStartCommand(intentFor(record.id.raw), 0, 1)
		idleUntil { shadowOf(service).isStoppedBySelf }

		assertEquals(record, store.get(record.id))
		assertFalse(store.isClaimed(record.id))
	}

	@Test
	fun `when the upload that holds the foreground notice ends, a running one takes it over`() {
		val waiting = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		store.update(waiting.id) {
			it.copy(phase = MediaUploadPhase.CONFIRMING, selfHref = "/upload/u1", confirmHref = "/upload/u1/received", confirmSentAt = System.currentTimeMillis())
		}
		val ending = store.create(uri = "content://files/2", fileName = "talk.mp3", byteLength = 1000, readlists = emptySet(), now = 0)
		val service = Robolectric.buildService(MediaUploadForegroundService::class.java).create().get()

		service.onStartCommand(intentFor(waiting.id.raw), 0, 1)
		service.onStartCommand(intentFor(ending.id.raw), 0, 2)
		idleUntil { !store.isHosted(ending.id) }

		assertEquals(waiting.jobId, shadowOf(service).lastForegroundNotificationId)
		val manager = application.getSystemService(NotificationManager::class.java)
		assertEquals(null, shadowOf(manager).getNotification(ending.jobId))
		assertFalse(shadowOf(service).isStoppedBySelf)
		service.onDestroy()
	}

	@Test
	fun `an upload that ended earlier does not take the foreground notice over`() {
		val endedEarlier = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		val waiting = store.create(uri = "content://files/2", fileName = "talk.mp3", byteLength = 1000, readlists = emptySet(), now = 0)
		store.update(waiting.id) {
			it.copy(phase = MediaUploadPhase.CONFIRMING, selfHref = "/upload/u1", confirmHref = "/upload/u1/received", confirmSentAt = System.currentTimeMillis())
		}
		val ending = store.create(uri = "content://files/3", fileName = "notes.epub", byteLength = 1000, readlists = emptySet(), now = 0)
		val service = Robolectric.buildService(MediaUploadForegroundService::class.java).create().get()

		for ((index, id) in listOf(endedEarlier.id, waiting.id, ending.id).withIndex()) service.onStartCommand(intentFor(id.raw), 0, index + 1)
		idleUntil { !store.isHosted(ending.id) }

		assertEquals(waiting.jobId, shadowOf(service).lastForegroundNotificationId)
		service.onDestroy()
	}
}

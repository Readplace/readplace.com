package com.readplace.android.media

import android.app.NotificationManager
import com.readplace.android.app.ResourceTranslations
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadStore
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class MediaUploadNotificationsTest {
	@get:Rule
	val folder = TemporaryFolder()

	private val application = RuntimeEnvironment.getApplication()
	private val notifications = MediaUploadNotifications(application, ResourceTranslations(application.resources))
	private val manager = application.getSystemService(NotificationManager::class.java)
	private val store by lazy { MediaUploadStore(folder.root) }

	private fun newRecord() = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 1000, now = 0)

	@Test
	fun `a running upload shows its progress under its job id, in the uploads channel`() {
		val record = checkNotNull(store.update(newRecord().id) { it.copy(phase = MediaUploadPhase.SENDING) })

		notifications.showRunning(record, MediaUploadNotice.of(record, 400, ResourceTranslations(application.resources)))

		val posted = shadowOf(shadowOf(manager).getNotification(record.jobId))
		assertEquals("Uploading Dune.epub", posted.contentTitle)
		assertEquals("40% complete", posted.contentText)
		assertEquals(40, posted.progress)
		assertTrue(posted.isOngoing)
		val channel = manager.getNotificationChannel(MediaUploadNotifications.CHANNEL_ID)
		assertEquals("File uploads", channel.name)
		assertEquals("Progress of the books, audio and video you share to Readplace.", channel.description)

		notifications.clearRunning(record)

		assertNull(shadowOf(manager).getNotification(record.jobId))
	}

	@Test
	fun `a starting upload shows a moving bar`() {
		val posted = shadowOf(notifications.starting(newRecord()))

		assertEquals("Preparing…", posted.contentText)
		assertTrue(posted.isIndeterminate)
	}

	@Test
	fun `a settled upload is posted under its own id, and a running or purged one is not`() {
		val record = newRecord()
		notifications.showSettled(record)
		notifications.showSettled(null)
		assertTrue(shadowOf(manager).allNotifications.isEmpty())

		val done = checkNotNull(store.update(record.id) { it.copy(phase = MediaUploadPhase.DONE) })
		notifications.showSettled(done)

		val posted = shadowOf(shadowOf(manager).getNotification(-done.jobId))
		assertEquals("Saved to Readplace", posted.contentTitle)
		assertEquals("Dune.epub", posted.contentText)

		notifications.clear(listOf(done))

		assertTrue(shadowOf(manager).allNotifications.isEmpty())
	}

	@Test
	fun `notices change only when what they say changes`() = runTest {
		val record = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 100L * 1024 * 1024, now = 0)
		store.update(record.id) { it.copy(phase = MediaUploadPhase.SENDING) }
		val seen = mutableListOf<MediaUploadNotice>()
		val collecting = launch { notifications.notices(store, record.id).take(3).toList(seen) }
		runCurrent()

		store.reportProgress(record.id, 1024L * 1024 + 4)
		runCurrent()
		store.reportProgress(record.id, 1024L * 1024 + 5000)
		runCurrent()
		store.reportProgress(record.id, 50L * 1024 * 1024)
		runCurrent()
		collecting.join()

		assertEquals(listOf("0% complete", "1% complete", "50% complete"), seen.map { it.text })
		assertEquals("50% complete", notifications.notices(store, record.id).first().text)
	}
}

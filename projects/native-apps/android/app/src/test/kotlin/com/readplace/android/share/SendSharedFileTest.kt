package com.readplace.android.share

import com.readplace.android.RecordingServer
import com.readplace.android.RecordingServer.Stub
import com.readplace.android.app.MediaUploadLine
import com.readplace.android.app.MediaUploadStatus
import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.NativeCleartextPolicy
import com.readplace.android.core.SirenLink
import com.readplace.android.core.TokenKey
import com.readplace.android.core.TokenStorage
import com.readplace.android.core.TokenStore
import com.readplace.android.core.media.MediaUploadFailure
import com.readplace.android.core.media.MediaUploadFixtures
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadStore
import com.readplace.android.core.media.SendMediaFile
import com.readplace.android.core.media.SharedFileFacts
import com.readplace.android.core.media.SharedFileReader
import com.readplace.android.core.media.StorageUpload
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SendSharedFileTest {
	@get:Rule
	val folder = TemporaryFolder()

	@get:Rule
	val readplace = RecordingServer()

	private val store by lazy { MediaUploadStore(folder.root) }
	private val scheduled = mutableListOf<MediaUploadId>()
	private var accepts = true
	private val book = SharedMediaFile(uri = "content://files/book", name = "Dune.epub", byteLength = 5_000)

	private class UnreadableStorage : TokenStorage {
		override fun readValue(key: TokenKey): Result<String?> = Result.failure(IllegalStateException("keystore"))

		override fun setValue(key: TokenKey, value: String) = Unit

		override fun removeValue(key: TokenKey) = Unit
	}

	private fun sender(tokens: TokenStore = MediaUploadFixtures.signedInStore()) =
		SendSharedFile(tokens = tokens, store = store, schedule = { scheduled += it; accepts }, now = { 42 })

	private fun view(start: SharedFileStart) = SharedFileView.of(start, store.snapshots.value, EnUsTranslations)

	@Test
	fun `a signed-in share creates the record and schedules it once`() {
		val start = sender().start(book)

		val record = store.records.single()
		assertEquals(SharedFileStart.Scheduled(record.id), start)
		assertEquals(listOf(record.id), scheduled)
		assertEquals("Dune.epub", record.fileName)
		assertEquals(5_000L, record.byteLength)
		assertEquals(42L, record.createdAt)
		assertEquals(SharedFileView.Uploading(fileName = "Dune.epub", percent = 0), view(start))
	}

	@Test
	fun `a signed-out share makes no record and schedules nothing`() {
		val start = sender(TokenStore(MediaUploadFixtures.MemoryTokenStorage())).start(book)

		assertEquals(SharedFileStart.NotLoggedIn, start)
		assertTrue(store.records.isEmpty())
		assertTrue(scheduled.isEmpty())
		val status = (view(start) as SharedFileView.Ended).status
		assertEquals("Sign in to Readplace and share the file again.", status.message)
		assertEquals(ShareStatusIcon.PERSON_ALERT, status.icon)
	}

	@Test
	fun `an unreadable sign-in names the store's failure`() {
		val start = sender(TokenStore(UnreadableStorage())).start(book)

		assertEquals(SharedFileStart.StorageUnavailable("IllegalStateException"), start)
		assertTrue(store.records.isEmpty())
		assertEquals(ShareStatusTone.ERROR, (view(start) as SharedFileView.Ended).status.tone)
	}

	@Test
	fun `work the system refuses says to share the file again`() {
		accepts = false

		val start = sender().start(book)

		assertEquals(SharedFileStart.NotScheduled, start)
		assertTrue(store.records.isEmpty())
		assertEquals(
			"Readplace couldn't finish this upload. Add the file again.",
			(view(start) as SharedFileView.Ended).status.message,
		)
	}

	@Test
	fun `a recreated sheet follows its upload without scheduling it again`() {
		val first = sender().start(book) as SharedFileStart.Scheduled

		assertEquals(first, sender().reattach(first.id))
		assertEquals(1, scheduled.size)

		store.delete(first.id)
		assertEquals(SharedFileStart.Gone, sender().reattach(first.id))
		assertEquals(
			"Readplace couldn't finish this upload. Add the file again.",
			(view(first) as SharedFileView.Ended).status.message,
		)
	}

	@Test
	fun `the sheet shows the upload's progress, then how it ended`() {
		val start = sender().start(book) as SharedFileStart.Scheduled
		store.update(start.id) { it.copy(phase = MediaUploadPhase.SENDING) }
		store.reportProgress(start.id, 2_000)
		assertEquals(SharedFileView.Uploading(fileName = "Dune.epub", percent = 40), view(start))

		store.update(start.id) { it.copy(phase = MediaUploadPhase.DONE) }
		val saved = (view(start) as SharedFileView.Ended).status
		assertEquals("Saved to Readplace", saved.message)
		assertEquals("Dune.epub", saved.subtitle)
		assertEquals(ShareStatusTone.SUCCESS, saved.tone)
	}

	@Test
	fun `a refusal shows its sentence with the served lines beneath it`() {
		val start = sender().start(book) as SharedFileStart.Scheduled
		store.update(start.id) {
			it.copy(phase = MediaUploadPhase.FAILED, failure = MediaUploadFailure.TOO_LONG, detail = MediaUploadFixtures.ALLOWANCE)
		}

		val tooLong = (view(start) as SharedFileView.Ended).status
		assertEquals(
			"This file is longer than your daily transcript allowance. Split it into shorter parts and add them one at a time.",
			tooLong.message,
		)
		assertEquals(MediaUploadFixtures.ALLOWANCE, tooLong.subtitle)
		assertEquals(ShareStatusIcon.WARNING_TRIANGLE, tooLong.icon)
		assertEquals(ShareStatusTone.ERROR, tooLong.tone)

		store.update(start.id) { it.copy(failure = MediaUploadFailure.SERVER_REFUSED, detail = "This book could not be read.") }
		val refused = (view(start) as SharedFileView.Ended).status
		assertEquals("This book could not be read.", refused.message)
		assertNull(refused.subtitle)
		assertEquals(ShareStatusTone.WARNING, refused.tone)

		store.update(start.id) { it.copy(failure = MediaUploadFailure.SIGN_IN_AGAIN, detail = null) }
		assertEquals(ShareStatusIcon.PERSON_ALERT, (view(start) as SharedFileView.Ended).status.icon)

		store.update(start.id) { it.copy(failure = null) }
		assertEquals(
			"Readplace couldn't finish this upload. Add the file again.",
			(view(start) as SharedFileView.Ended).status.message,
		)
	}

	@Test
	fun `a saved share offers the server's link`() {
		val start = sender().start(book) as SharedFileStart.Scheduled
		store.update(start.id) { it.copy(phase = MediaUploadPhase.DONE) }
		assertNull((view(start) as SharedFileView.Ended).item)

		store.update(start.id) { it.copy(openTitle = "Open it", openHref = "/queue/abc/view") }
		assertEquals(
			SirenLink(rel = listOf("related"), href = "/queue/abc/view", title = "Open it"),
			(view(start) as SharedFileView.Ended).item,
		)
	}

	private fun TestScope.engine(): SendMediaFile {
		readplace.handle { request ->
			when (request.path) {
				"/" -> Stub.json(200, MediaUploadFixtures.collection())
				else -> Stub.json(200, MediaUploadFixtures.entry())
			}
		}
		val io = StandardTestDispatcher(testScheduler)
		return SendMediaFile(
			store = store,
			api = MediaUploadFixtures.api(readplace.baseUrl, io),
			storage = StorageUpload(NativeCleartextPolicy(emptySet()), io),
			files = NoBytes,
			ioDispatcher = io,
			now = { testScheduler.currentTime },
			recordSave = { throw AssertionError("no save expected") },
			sharedReadlists = { emptySet() },
		)
	}

	private object NoBytes : SharedFileReader {
		override fun facts(uri: String) = throw AssertionError("facts were read before the start")

		override fun byteLength(uri: String): Long? = null

		override fun open(uri: String) = throw AssertionError("a refused file is never opened")

		override fun durationSeconds(uri: String): Double? = null
	}

	private fun rows() = MediaUploadStatus.lines(store.snapshots.value, EnUsTranslations)

	@Test
	fun `each picked file becomes its own upload`() {
		val talk = SharedMediaFile(uri = "content://files/talk", name = "talk.mp3", byteLength = null)

		val started = sender().startEach(listOf(book, talk))

		assertEquals(store.records.map { it.id }, started)
		assertEquals(started, scheduled)
		assertEquals(listOf("Dune.epub", "talk.mp3"), store.records.map { it.fileName })
	}

	@Test
	fun `a picked file of another type is refused in its own row`() = runTest {
		val picture = SharedMediaFile.described("content://files/photo") {
			SharedFileFacts(displayName = "photo.png", mimeType = "image/png", byteLength = 10)
		}

		val started = sender().startEach(listOf(picture, book))
		engine().run(started.first())

		val refused = rows().single { it.id == started.first() } as MediaUploadLine.Failed
		assertEquals("photo.png", refused.fileName)
		assertTrue(refused.text.startsWith("Couldn't upload photo.png\nThat file type isn't supported."))
		assertEquals(MediaUploadPhase.WAITING, store.get(started.last())?.phase)
	}

	@Test
	fun `a picked file the system will not start says so in its row`() {
		accepts = false

		sender().startEach(listOf(book))

		val row = rows().single() as MediaUploadLine.Failed
		assertEquals("Couldn't upload Dune.epub\nReadplace couldn't finish this upload. Add the file again.", row.text)
	}

	@Test
	fun `a file picked after signing out makes no record`() {
		assertEquals(
			emptyList<MediaUploadId>(),
			sender(TokenStore(MediaUploadFixtures.MemoryTokenStorage())).startEach(listOf(book)),
		)
		assertTrue(store.records.isEmpty())
	}
}

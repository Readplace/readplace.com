package com.readplace.android.core.media

import com.readplace.android.RecordingServer
import com.readplace.android.RecordingServer.Gate
import com.readplace.android.RecordingServer.Stub
import com.readplace.android.core.AccessToken
import com.readplace.android.core.OAuthTokens
import com.readplace.android.core.RefreshToken
import com.readplace.android.core.TokenStore
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MediaUploadSweepTest {
	@get:Rule
	val readplace = RecordingServer()

	@get:Rule
	val folder = TemporaryFolder()

	private val store by lazy { MediaUploadStore(folder.root) }
	private val live = mutableSetOf<MediaUploadId>()

	private fun TestScope.sweep(
		tokens: TokenStore = MediaUploadFixtures.signedInStore(),
		baseUrl: String = readplace.baseUrl,
	): MediaUploadSweep {
		val io = StandardTestDispatcher(testScheduler)
		val oauth = MediaUploadFixtures.oauth(baseUrl, tokens)
		return MediaUploadSweep(store, MediaUploadFixtures.api(baseUrl, io, tokens, oauth), hasLiveHost = { it.id in live }, now = { OPENED_AT + testScheduler.currentTime })
	}

	private fun record(
		phase: MediaUploadPhase,
		scheduled: Boolean = true,
		confirmSentAt: Long? = null,
		selfHref: String = "/upload/u1",
	): MediaUploadRecord {
		val created = store.create(uri = "content://files/1", fileName = "Dune.epub", byteLength = 5_000, readlists = emptySet(), now = 0)
		return checkNotNull(
			store.update(created.id) {
				it.copy(
					phase = phase,
					scheduled = scheduled,
					selfHref = selfHref,
					confirmHref = "$selfHref/received",
					confirmMethod = "POST",
					stagedAt = 0,
					confirmSentAt = confirmSentAt,
				)
			},
		)
	}

	private fun answerState(stub: Stub) {
		readplace.handle { if (it.path == "/upload/u1") stub else Stub.json(404, "{}") }
	}

	@Test
	fun `a done upload is forgotten`() = runTest {
		val done = record(MediaUploadPhase.DONE)

		sweep().sweep()

		assertNull(store.get(done.id))
	}

	@Test
	fun `a failed upload stays until the reader dismisses it`() = runTest {
		val failed = record(MediaUploadPhase.FAILED)

		sweep().sweep()

		assertEquals(failed, store.get(failed.id))
	}

	@Test
	fun `a share that is still starting is left alone`() = runTest {
		val starting = record(MediaUploadPhase.WAITING, scheduled = false)

		sweep().sweep()

		assertEquals(starting, store.get(starting.id))
	}

	@Test
	fun `an upload with a running host is left alone`() = runTest {
		val running = record(MediaUploadPhase.SENDING)
		live += running.id

		sweep().sweep()

		assertEquals(running, store.get(running.id))
	}

	@Test
	fun `an upload whose host died asks to share the file again without asking the server`() = runTest {
		val orphan = record(MediaUploadPhase.SENDING)

		sweep().sweep()

		val failed = checkNotNull(store.get(orphan.id))
		assertEquals(MediaUploadPhase.FAILED, failed.phase)
		assertEquals(MediaUploadFailure.SHARE_AGAIN, failed.failure)
		assertTrue(readplace.records.isEmpty())
	}

	@Test
	fun `a lost confirm the server accepted is done`() = runTest {
		answerState(Stub.redirect("/queue"))
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)

		sweep().sweep()

		val done = checkNotNull(store.get(lost.id))
		assertEquals(MediaUploadPhase.DONE, done.phase)
		assertNull(done.confirmSentAt)
	}

	@Test
	fun `a lost confirm the server refused shows the server's words`() = runTest {
		answerState(Stub.json(422, MediaUploadFixtures.refusal("unreadable_book", "This book could not be read.")))
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)

		sweep().sweep()

		val failed = checkNotNull(store.get(lost.id))
		assertEquals(MediaUploadFailure.SERVER_REFUSED, failed.failure)
		assertEquals("This book could not be read.", failed.detail)
		assertNull(failed.confirmSentAt)
	}

	@Test
	fun `a lost confirm whose upload is gone may already be saved`() = runTest {
		answerState(Stub.json(404, "{}"))
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)

		sweep().sweep()

		assertEquals(MediaUploadFailure.MAY_ALREADY_BE_SAVED, store.get(lost.id)?.failure)
	}

	@Test
	fun `a lost confirm the server never received can be confirmed again`() = runTest {
		answerState(Stub.json(200, MediaUploadFixtures.staged("u1", storageUrl = "https://storage.example/bucket")))
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)

		sweep().sweep()

		val failed = checkNotNull(store.get(lost.id))
		assertEquals(MediaUploadFailure.SHARE_AGAIN, failed.failure)
		assertTrue(failed.canRetry)
		assertNull(failed.confirmSentAt)
	}

	@Test
	fun `a lost confirm waits for the next open while the server errs`() = runTest {
		answerState(Stub.json(500, "{}"))
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)

		sweep().sweep()

		assertEquals(lost, store.get(lost.id))
	}

	@Test
	fun `a lost confirm waits for the next open while signed out of the server`() = runTest {
		readplace.handle {
			when (it.path) {
				"/oauth/token" -> Stub.json(400, """{"error":"invalid_grant"}""")
				else -> Stub.json(401, "{}")
			}
		}
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)

		sweep().sweep()

		assertEquals(lost, store.get(lost.id))
	}

	@Test
	fun `a lost confirm waits for the next open without a connection`() = runTest {
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)

		sweep(baseUrl = "http://127.0.0.1:1").sweep()

		assertEquals(lost, store.get(lost.id))
	}

	@Test
	fun `a lost confirm waits for the next open when the session changed during a refresh`() = runTest {
		val tokens = MediaUploadFixtures.signedInStore("stale")
		val oauth = MediaUploadFixtures.oauth(readplace.baseUrl, tokens)
		readplace.handle {
			oauth.endSession()
			tokens.save(OAuthTokens(AccessToken("second-reader"), RefreshToken("second-refresh")))
			Stub.json(401, "{}")
		}
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)
		val io = StandardTestDispatcher(testScheduler)

		MediaUploadSweep(store, MediaUploadFixtures.api(readplace.baseUrl, io, tokens, oauth), hasLiveHost = { false }, now = { OPENED_AT }).sweep()

		assertEquals(lost, store.get(lost.id))
	}

	@Test
	fun `an upload that finishes while another is checked stays saved`() = runTest {
		record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)
		val finishing = record(MediaUploadPhase.SENDING, selfHref = "/upload/u2")
		live += finishing.id
		readplace.handle {
			store.update(finishing.id) { it.copy(phase = MediaUploadPhase.DONE) }
			live -= finishing.id
			Stub.redirect("/queue")
		}

		sweep().sweep()

		assertEquals(MediaUploadPhase.DONE, store.get(finishing.id)?.phase)
	}

	@Test
	fun `an upload that settles while the server is asked about it keeps how it ended`() = runTest {
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = 1)
		readplace.handle {
			store.update(lost.id) { it.copy(phase = MediaUploadPhase.DONE, confirmSentAt = null) }
			Stub.json(404, "{}")
		}

		sweep().sweep()

		assertEquals(MediaUploadPhase.DONE, store.get(lost.id)?.phase)
	}

	@Test
	fun `a confirm sent ten seconds ago is asked about only after the rest of the minute`() = runTest {
		var askedAt: Long? = null
		readplace.handle {
			askedAt = testScheduler.currentTime
			Stub.redirect("/queue")
		}
		val lost = record(MediaUploadPhase.CONFIRMING, confirmSentAt = OPENED_AT - 10_000)

		sweep().sweep()

		assertEquals(50_000L, askedAt)
		assertEquals(MediaUploadPhase.DONE, store.get(lost.id)?.phase)
	}

	@Test
	fun `a young confirm does not hold back the other uploads`() = runTest {
		val gate = Gate()
		readplace.handle { gate.holding(Stub.redirect("/queue")) }
		record(MediaUploadPhase.CONFIRMING, confirmSentAt = OPENED_AT)
		record(MediaUploadPhase.CONFIRMING, confirmSentAt = OPENED_AT - 60_000, selfHref = "/upload/u2")

		val sweeping = launch { sweep().sweep() }
		runCurrent()
		gate.awaitArrival()
		val askedAtOnce = readplace.records.map { it.path }
		gate.release()
		sweeping.join()

		assertEquals(listOf("/upload/u2"), askedAtOnce)
		assertEquals(listOf("/upload/u2", "/upload/u1"), readplace.records.map { it.path })
	}

	private companion object {
		const val OPENED_AT = 1_000_000L
	}
}

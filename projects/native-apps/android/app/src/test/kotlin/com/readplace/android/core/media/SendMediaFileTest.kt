package com.readplace.android.core.media

import com.readplace.android.RecordingServer
import com.readplace.android.RecordingServer.Gate
import com.readplace.android.RecordingServer.Record
import com.readplace.android.RecordingServer.Stub
import com.readplace.android.core.AccessToken
import com.readplace.android.core.NativeCleartextPolicy
import com.readplace.android.core.OAuthTokens
import com.readplace.android.core.RefreshToken
import com.readplace.android.core.SirenLink
import com.readplace.android.core.TokenStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException
import java.io.InputStream
import java.util.concurrent.atomic.AtomicInteger

class SendMediaFileTest {
	@get:Rule
	val readplace = RecordingServer()

	@get:Rule
	val storage = RecordingServer()

	@get:Rule
	val folder = TemporaryFolder()

	private class FakeFiles(var content: ByteArray) : SharedFileReader {
		var reportedSize: Long? = content.size.toLong()
		var duration: Double? = null
		var missing = false
		var opens = 0

		override fun facts(uri: String) = SharedFileFacts(displayName = null, mimeType = null, byteLength = reportedSize)

		override fun byteLength(uri: String): Long? {
			if (missing) throw FileNotFoundException(uri)
			return reportedSize
		}

		override fun open(uri: String): InputStream {
			opens++
			if (missing) throw FileNotFoundException(uri)
			return ByteArrayInputStream(content)
		}

		override fun durationSeconds(uri: String): Double? = duration
	}

	private inner class Scenario {
		val confirms = mutableListOf(Stub.redirect("/queue"))
		val states = mutableListOf<Stub>()
		val items = mutableListOf<Stub>()
		val stores = mutableListOf(Stub(201))
		val collections = mutableListOf(Stub.json(200, MediaUploadFixtures.collection()))
		val entries = mutableListOf(Stub.json(200, MediaUploadFixtures.entry()))
		val stages = mutableListOf<Stub>()
		var onStorage: () -> Unit = {}
		var onCollection: () -> Unit = {}
		var onStage: () -> Unit = {}
		var onConfirm: () -> Unit = {}
		var tokenAnswer = Stub.json(200, MediaUploadFixtures.tokenResponse("fresh"))
		var confirmGate: Gate? = null
		private val staged = AtomicInteger()

		fun next(queue: MutableList<Stub>): Stub = synchronized(queue) { if (queue.size > 1) queue.removeAt(0) else queue.first() }

		fun install() {
			readplace.handle { record -> readplaceAnswer(record) }
			storage.handle {
				onStorage()
				next(stores)
			}
		}

		private fun readplaceAnswer(record: Record): Stub =
			when {
				record.path == "/oauth/token" -> tokenAnswer
				record.path == "/" -> next(collections).also { onCollection() }
				record.path == "/upload" && record.method == "GET" -> next(entries)
				record.path == "/upload" -> if (onStage().let { stages.isNotEmpty() }) {
					next(stages)
				} else {
					Stub.json(200, MediaUploadFixtures.staged("u${staged.incrementAndGet()}", storageUrl = "${storage.baseUrl}/bucket"))
				}
				record.path.endsWith("/received") -> onConfirm().let { confirmGate?.holding(next(confirms)) ?: next(confirms) }
				record.path.endsWith("/item") -> next(items)
				record.path.startsWith("/upload/") -> next(states)
				else -> Stub.json(404, "{}")
			}
	}

	private val content = ByteArray(5_000) { (it % 7).toByte() }
	private val files = FakeFiles(content)
	private val store by lazy { MediaUploadStore(folder.root) }
	private var saves = 0

	private fun TestScope.sender(
		tokens: TokenStore = MediaUploadFixtures.signedInStore(),
		baseUrl: String = readplace.baseUrl,
	): SendMediaFile {
		val io = StandardTestDispatcher(testScheduler)
		return SendMediaFile(
			store = store,
			api = MediaUploadFixtures.api(baseUrl, io, tokens),
			storage = StorageUpload(NativeCleartextPolicy(setOf(storage.host)), io),
			files = files,
			ioDispatcher = io,
			now = { testScheduler.currentTime },
			recordSave = { saves++ },
		)
	}

	private fun newRecord(
		name: String = "Dune.epub",
		size: Long? = content.size.toLong(),
		readlists: Set<String> = emptySet(),
	): MediaUploadRecord =
		store.create(uri = "content://files/1", fileName = name, byteLength = size, readlists = readlists, now = 0)

	private fun stagedRecord(phase: MediaUploadPhase, confirmSentAt: Long? = null): MediaUploadRecord {
		val record = newRecord()
		return store.update(record.id) {
			it.copy(
				phase = phase,
				selfHref = "/upload/u0",
				confirmHref = "/upload/u0/received",
				confirmMethod = "POST",
				stagedAt = 0,
				confirmSentAt = confirmSentAt,
				sends = 1,
			)
		}!!
	}

	private fun phaseOf(record: MediaUploadRecord) = store.get(record.id)?.phase

	@Test
	fun `the normal run makes exactly collection, entry, stage, storage, confirm`() = runTest {
		Scenario().install()
		val record = newRecord()

		val result = sender().run(record.id)

		assertEquals(MediaRunResult.Settled, result)
		assertEquals(listOf("GET /", "GET /upload", "POST /upload", "POST /upload/u1/received"), readplace.records.map { "${it.method} ${it.path}" })
		assertEquals(1, storage.records.size)
		assertTrue(String(storage.records.single().body, Charsets.ISO_8859_1).contains("filename=\"Dune.epub\""))
		val done = store.get(record.id)!!
		assertEquals(MediaUploadPhase.DONE, done.phase)
		assertNull(done.confirmSentAt)
		assertEquals(1, done.sends)
		assertEquals(content.size.toLong(), store.progress[record.id])
		assertEquals(1, saves)
		assertFalse(store.isClaimed(record.id))
	}

	@Test
	fun `a storage 5xx or a dropped connection confirms first, because the bytes may have arrived`() = runTest {
		val scenario = Scenario().apply { stores[0] = Stub(503) }
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(1, readplace.records("/upload/u1/received").size)
		assertEquals(1, readplace.records.count { it.path == "/upload" && it.method == "POST" })
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
	}

	@Test
	fun `a record a dead process left sending or confirming is confirmed first`() = runTest {
		Scenario().install()
		for (phase in listOf(MediaUploadPhase.SENDING, MediaUploadPhase.CONFIRMING)) {
			val record = stagedRecord(phase)

			assertEquals(MediaRunResult.Settled, sender().run(record.id))

			assertEquals(MediaUploadPhase.DONE, phaseOf(record))
		}
		assertEquals(listOf("POST /upload/u0/received", "POST /upload/u0/received"), readplace.records.map { "${it.method} ${it.path}" })
		assertEquals(0, storage.records.size)
	}

	@Test
	fun `not received in the same run, with a form under an hour old, sends again with the held form`() = runTest {
		val scenario = Scenario()
		scenario.confirms.clear()
		scenario.confirms += Stub.json(409, MediaUploadFixtures.refusal("upload_not_received", "Not received"))
		scenario.confirms += Stub.redirect("/queue")
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(2, storage.records.size)
		assertEquals(1, readplace.records.count { it.path == "/upload" && it.method == "POST" })
		assertEquals(2, store.get(record.id)!!.sends)
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
	}

	@Test
	fun `not received with no form held stages again, then sends`() = runTest {
		val scenario = Scenario()
		scenario.entries[0] = Stub.json(200, MediaUploadFixtures.entry(withReadlists = true))
		scenario.confirms.clear()
		scenario.confirms += Stub.json(409, MediaUploadFixtures.refusal("upload_not_received", "Not received"))
		scenario.confirms += Stub.redirect("/queue")
		scenario.install()
		val record = stagedRecord(MediaUploadPhase.CONFIRMING)
		store.update(record.id) { it.copy(readlists = setOf("/readlist/work")) }

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals("fileName=Dune.epub&byteLength=5000&readlists=%2Freadlist%2Fwork", stagedForm())

		assertEquals(
			listOf("POST /upload/u0/received", "GET /", "GET /upload", "POST /upload", "POST /upload/u1/received"),
			readplace.records.map { "${it.method} ${it.path}" },
		)
		assertEquals(1, storage.records.size)
		assertEquals("/upload/u1", store.get(record.id)!!.selfHref)
	}

	@Test
	fun `a form older than an hour is not reused`() = runTest {
		val scenario = Scenario()
		scenario.confirms.clear()
		scenario.confirms += Stub.json(409, MediaUploadFixtures.refusal("upload_not_received", "Not received"))
		scenario.confirms += Stub.redirect("/queue")
		scenario.onStorage = { testScheduler.advanceTimeBy(2 * 60 * 60 * 1000L) }
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(2, readplace.records.count { it.path == "/upload" && it.method == "POST" })
	}

	@Test
	fun `a storage 4xx stages again once, and a second one fails`() = runTest {
		val once = Scenario().apply { stores[0] = Stub(403); stores += Stub(201) }
		once.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
		assertEquals(2, readplace.records.count { it.path == "/upload" && it.method == "POST" })
		assertEquals(listOf("POST /upload/u2/received"), readplace.records.filter { it.path.endsWith("/received") }.map { "${it.method} ${it.path}" })

		Scenario().apply { stores[0] = Stub(400) }.install()
		val twice = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(twice.id))
		assertEquals(MediaUploadPhase.FAILED, phaseOf(twice))
		assertEquals(MediaUploadFailure.SHARE_AGAIN, store.get(twice.id)!!.failure)
	}

	@Test
	fun `a confirm with no HTTP answer reads the state after a minute and never stages again`() = runTest {
		val scenario = Scenario()
		scenario.stages += Stub.json(
			200,
			"""{ "class": ["upload-staged"], "links": [{ "rel": ["self"], "href": "/upload/u1" }], "actions": [
				{ "name": "upload-content", "href": "${storage.baseUrl}/bucket", "method": "POST", "type": "multipart/form-data",
					"fields": [{ "name": "key", "type": "hidden", "value": "k" }, { "name": "file", "type": "file" }] },
				{ "name": "confirm-received", "href": "http://127.0.0.1:1/upload/u1/received", "method": "POST" } ] }""",
		)
		scenario.states += Stub.redirect("/queue")
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(listOf("GET /", "GET /upload", "POST /upload", "GET /upload/u1"), readplace.records.map { "${it.method} ${it.path}" })
		assertTrue(testScheduler.currentTime >= 60_000)
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
		assertNull(store.get(record.id)!!.confirmSentAt)
		assertEquals(1, saves)
	}

	@Test
	fun `a lost confirm whose upload is still staged is confirmed again`() = runTest {
		Scenario().apply { states += Stub.json(200, MediaUploadFixtures.staged("u0", storageUrl = "unused", withContent = false)) }.install()
		val record = stagedRecord(MediaUploadPhase.CONFIRMING, confirmSentAt = 0)

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(listOf("GET /upload/u0", "POST /upload/u0/received"), readplace.records.map { "${it.method} ${it.path}" })
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
	}

	@Test
	fun `a lost confirm whose upload failed or expired settles without staging`() = runTest {
		val scenario = Scenario()
		scenario.states += Stub.json(422, MediaUploadFixtures.refusal("upload_failed", "That file could not be processed."))
		scenario.states += Stub.json(404, MediaUploadFixtures.refusal("upload_session_not_found", "Gone"))
		scenario.install()
		val failed = stagedRecord(MediaUploadPhase.CONFIRMING, confirmSentAt = 0)
		val gone = stagedRecord(MediaUploadPhase.CONFIRMING, confirmSentAt = 0)

		sender().run(failed.id)
		sender().run(gone.id)

		assertEquals(MediaUploadFailure.SERVER_REFUSED, store.get(failed.id)!!.failure)
		assertEquals("That file could not be processed.", store.get(failed.id)!!.detail)
		assertFalse(store.get(failed.id)!!.canRetry)
		assertEquals(MediaUploadFailure.MAY_ALREADY_BE_SAVED, store.get(gone.id)!!.failure)
		assertTrue(readplace.records.none { it.method == "POST" })
	}

	@Test
	fun `a 404 to a confirm after a lost one asks the reader to check the list`() = runTest {
		val scenario = Scenario()
		scenario.states += Stub.json(200, MediaUploadFixtures.staged("u0", storageUrl = "unused", withContent = false))
		scenario.confirms[0] = Stub.json(404, MediaUploadFixtures.refusal("upload_session_not_found", "Gone"))
		scenario.install()
		val record = stagedRecord(MediaUploadPhase.CONFIRMING, confirmSentAt = 0)

		sender().run(record.id)

		assertEquals(MediaUploadFailure.MAY_ALREADY_BE_SAVED, store.get(record.id)!!.failure)
		assertTrue(readplace.records.none { it.path == "/upload" })
	}

	@Test
	fun `a 404 to a first confirm stages again`() = runTest {
		val scenario = Scenario()
		scenario.confirms.clear()
		scenario.confirms += Stub.json(404, MediaUploadFixtures.refusal("upload_session_not_found", "Gone"))
		scenario.confirms += Stub.redirect("/queue")
		scenario.install()
		val record = stagedRecord(MediaUploadPhase.CONFIRMING)

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
		assertEquals(1, readplace.records.count { it.path == "/upload" && it.method == "POST" })
	}

	@Test
	fun `a quota or a locked account fails with the server's words, keeps the confirm, and Try again only confirms`() = runTest {
		for ((status, code) in listOf(422 to "transcript-quota", 422 to "book-quota", 403 to null)) {
			val scenario = Scenario()
			scenario.confirms.clear()
			scenario.confirms += Stub.json(status, MediaUploadFixtures.refusal(code, "Refused ${code ?: "locked"}"))
			scenario.confirms += Stub.redirect("/queue")
			scenario.install()
			val record = newRecord()
			sender().run(record.id)
			val failed = store.get(record.id)!!
			assertEquals(MediaUploadFailure.SERVER_REFUSED, failed.failure)
			assertEquals("Refused ${code ?: "locked"}", failed.detail)
			assertTrue(failed.canRetry)
			assertEquals("/upload/u1/received", failed.confirmHref)
			val storageBefore = storage.records.size
			val confirmsBefore = readplace.records.count { it.path.endsWith("/received") }

			MediaUploadRetry(store) { true }.tryAgain(record.id)
			sender().run(record.id)

			assertEquals(MediaUploadPhase.DONE, phaseOf(record))
			assertEquals(storageBefore, storage.records.size)
			assertEquals(confirmsBefore + 1, readplace.records.count { it.path.endsWith("/received") })
		}
	}

	@Test
	fun `Try again that finds the upload gone asks for the file again`() = runTest {
		Scenario().apply { confirms[0] = Stub.json(404, MediaUploadFixtures.refusal("upload_session_not_found", "Gone")) }.install()
		val record = stagedRecord(MediaUploadPhase.CONFIRMING)
		store.update(record.id) { it.copy(retryConfirmOnly = true) }

		sender().run(record.id)

		assertEquals(MediaUploadFailure.SHARE_AGAIN, store.get(record.id)!!.failure)
		assertFalse(store.get(record.id)!!.retryConfirmOnly)
		assertTrue(readplace.records.none { it.path == "/upload" })
	}

	@Test
	fun `any other 413 or 422 fails with the server's words and no retry`() = runTest {
		for ((status, code) in listOf(413 to "upload_too_large", 422 to "transcript-too-long", 422 to "upload_unsupported_type")) {
			Scenario().apply { confirms[0] = Stub.json(status, MediaUploadFixtures.refusal(code, "No $code")) }.install()
			val record = newRecord()

			sender().run(record.id)

			assertEquals(MediaUploadFailure.SERVER_REFUSED, store.get(record.id)!!.failure)
			assertEquals("No $code", store.get(record.id)!!.detail)
			assertFalse(store.get(record.id)!!.canRetry)
		}
	}

	@Test
	fun `a 5xx to a confirm keeps the time it was sent, and the next run asks for the state`() = runTest {
		val scenario = Scenario()
		scenario.confirms[0] = Stub.json(502, "{}")
		scenario.states += Stub.redirect("/queue")
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.RetryLater, sender().run(record.id))
		assertEquals(MediaUploadPhase.CONFIRMING, phaseOf(record))
		assertEquals(0L, store.get(record.id)!!.confirmSentAt)

		assertEquals(MediaRunResult.Settled, sender().run(record.id))
		assertEquals(1, readplace.records("/upload/u1/received").size)
		assertEquals(1, storage.records.size)
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
	}

	@Test
	fun `a 4xx to a confirm still forgets the time it was sent`() = runTest {
		Scenario().apply { confirms[0] = Stub.json(422, MediaUploadFixtures.refusal("unreadable-audio", "Unreadable")) }.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(MediaUploadPhase.FAILED, phaseOf(record))
		assertNull(store.get(record.id)!!.confirmSentAt)
	}

	@Test
	fun `a 401 after the refresh asks the reader to sign in`() = runTest {
		Scenario().apply { confirms[0] = Stub.json(401, "{}") }.install()
		val record = newRecord()

		sender().run(record.id)

		assertEquals(MediaUploadFailure.SIGN_IN_AGAIN, store.get(record.id)!!.failure)
		assertEquals(1, readplace.records("/oauth/token").size)
	}

	@Test
	fun `a 401 before staging asks the reader to sign in`() = runTest {
		Scenario().apply { entries[0] = Stub.json(401, "{}") }.install()
		val record = newRecord()

		sender().run(record.id)

		assertEquals(MediaUploadFailure.SIGN_IN_AGAIN, store.get(record.id)!!.failure)
	}

	@Test
	fun `a signed-out reader's run writes nothing and posts nothing`() = runTest {
		Scenario().install()
		val record = newRecord()
		val signedOut = TokenStore(MediaUploadFixtures.MemoryTokenStorage())

		assertEquals(MediaRunResult.Stopped, sender(signedOut).run(record.id))

		assertEquals(record, store.get(record.id))
		assertEquals(0, readplace.records.size)
		assertFalse(store.isClaimed(record.id))
	}

	@Test
	fun `a 5xx or no connection before staging keeps the record for the host to retry`() = runTest {
		Scenario().apply { collections[0] = Stub.json(503, "{}") }.install()
		val record = newRecord()

		assertEquals(MediaRunResult.RetryLater, sender().run(record.id))
		assertEquals(record, store.get(record.id))

		Scenario().apply { entries[0] = Stub.json(500, "{}") }.install()
		assertEquals(MediaRunResult.RetryLater, sender().run(record.id))
		assertEquals(record, store.get(record.id))
	}

	@Test
	fun `a refused stage fails with the server's words`() = runTest {
		Scenario().apply { stages += Stub.json(403, MediaUploadFixtures.refusal(code = null, message = "Your account is locked.")) }.install()
		val record = newRecord()

		sender().run(record.id)

		assertEquals(MediaUploadFailure.SERVER_REFUSED, store.get(record.id)!!.failure)
		assertEquals("Your account is locked.", store.get(record.id)!!.detail)
		assertEquals(0, storage.records.size)
	}

	@Test
	fun `a collection refusal or an unreadable answer fails the record`() = runTest {
		val answers = listOf(
			Stub.json(403, MediaUploadFixtures.refusal(code = null, message = "Locked")),
			Stub.json(404, """{ "class": ["error"], "properties": { "code": "x", "message": "Missing" } }"""),
			Stub.json(200, "not json"),
			Stub(200, headers = mapOf("Content-Type" to "text/html"), body = "<html>".toByteArray()),
		)
		for (answer in answers) {
			Scenario().apply { collections[0] = answer }.install()
			val record = newRecord()

			sender().run(record.id)

			assertEquals(MediaUploadFailure.SERVER_REFUSED, store.get(record.id)!!.failure)
		}
	}

	@Test
	fun `a collection with no upload link fails the record`() = runTest {
		Scenario().apply { collections[0] = Stub.json(200, MediaUploadFixtures.collection(uploadHref = null)) }.install()
		val record = newRecord()

		sender().run(record.id)

		assertEquals(MediaUploadFailure.NO_UPLOAD_LINK, store.get(record.id)!!.failure)
	}

	@Test
	fun `a file refused by the checks fails before any stage`() = runTest {
		Scenario().install()
		val tooLarge = newRecord(name = "huge.epub", size = 300L * 1024 * 1024)
		val unsupported = newRecord(name = "clip.mov")
		val empty = newRecord(name = "empty.mp3", size = 0)
		files.duration = 4000.0
		val tooLong = newRecord(name = "talk.mp3")

		for (record in listOf(tooLarge, unsupported, empty, tooLong)) sender().run(record.id)

		assertEquals(MediaUploadFailure.TOO_LARGE, store.get(tooLarge.id)!!.failure)
		assertEquals("200 MB", store.get(tooLarge.id)!!.detail)
		assertEquals(MediaUploadFailure.UNSUPPORTED_TYPE, store.get(unsupported.id)!!.failure)
		assertEquals(MediaUploadFailure.EMPTY, store.get(empty.id)!!.failure)
		assertEquals(MediaUploadFailure.TOO_LONG, store.get(tooLong.id)!!.failure)
		assertEquals(MediaUploadFixtures.ALLOWANCE, store.get(tooLong.id)!!.detail)
		assertTrue(readplace.records.none { it.method == "POST" })
	}

	@Test
	fun `an unknown size is read from the provider, or counted once before staging`() = runTest {
		Scenario().install()
		val fromProvider = newRecord(size = null)
		sender().run(fromProvider.id)
		assertEquals(content.size.toLong(), store.get(fromProvider.id)!!.byteLength)
		assertEquals(1, files.opens)

		files.reportedSize = null
		val counted = newRecord(size = null)
		sender().run(counted.id)

		assertEquals(content.size.toLong(), store.get(counted.id)!!.byteLength)
		assertEquals(MediaUploadPhase.DONE, phaseOf(counted))
		assertEquals(3, files.opens)
	}

	@Test
	fun `a missing file, or one that is not the promised length, asks for the file again`() = runTest {
		Scenario().install()
		files.missing = true
		val missingBeforeStage = newRecord(size = null)
		sender().run(missingBeforeStage.id)
		assertEquals(MediaUploadFailure.SHARE_AGAIN, store.get(missingBeforeStage.id)!!.failure)

		val missingAtSend = newRecord()
		sender().run(missingAtSend.id)
		assertEquals(MediaUploadFailure.FILE_UNREADABLE, store.get(missingAtSend.id)!!.failure)

		files.missing = false
		val wrongLength = newRecord(size = content.size + 10L)
		sender().run(wrongLength.id)
		assertEquals(MediaUploadFailure.SHARE_AGAIN, store.get(wrongLength.id)!!.failure)
		assertTrue(readplace.records.none { it.path.endsWith("/received") })
	}

	@Test
	fun `a file that can no longer be opened settles as unreadable`() = runTest {
		Scenario().install()
		val revoked = object : SharedFileReader by files {
			override fun open(uri: String): InputStream = throw SecurityException("grant ended")

			override fun byteLength(uri: String): Long = throw SecurityException("grant ended")
		}
		val io = StandardTestDispatcher(testScheduler)
		val sender = SendMediaFile(
			store, MediaUploadFixtures.api(readplace.baseUrl, io), StorageUpload(NativeCleartextPolicy(setOf(storage.host)), io),
			revoked, io, now = { testScheduler.currentTime }, recordSave = {},
		)
		val atSend = newRecord()
		val atLength = newRecord(size = null)

		sender.run(atSend.id)
		sender.run(atLength.id)

		assertEquals(MediaUploadFailure.FILE_UNREADABLE, store.get(atSend.id)!!.failure)
		assertEquals(MediaUploadFailure.FILE_UNREADABLE, store.get(atLength.id)!!.failure)
	}

	@Test
	fun `the body is started at most three times`() = runTest {
		val scenario = Scenario()
		scenario.stores[0] = Stub(503)
		scenario.confirms[0] = Stub.json(409, MediaUploadFixtures.refusal("upload_not_received", "Not received"))
		scenario.install()
		val record = newRecord()

		sender().run(record.id)

		assertEquals(3, storage.records.size)
		assertEquals(MediaUploadFailure.SHARE_AGAIN, store.get(record.id)!!.failure)
	}

	@Test
	fun `removing the record between the body and the confirm sends no confirm`() = runTest {
		val record = newRecord()
		Scenario().apply { onStorage = { store.delete(record.id) } }.install()

		assertEquals(MediaRunResult.Stopped, sender().run(record.id))

		assertTrue(readplace.records.none { it.path.endsWith("/received") })
		assertNull(store.get(record.id))
	}

	@Test
	fun `a purge mid-send leaves no record`() = runTest {
		val record = newRecord()
		Scenario().apply { onStorage = { store.purgeAll() } }.install()

		sender().run(record.id)

		assertEquals(emptyList<MediaUploadRecord>(), store.records)
		assertTrue(readplace.records.none { it.path.endsWith("/received") })
	}

	@Test
	fun `a second worker on a claimed record sends nothing, and a settled or missing record is left alone`() = runTest {
		Scenario().install()
		val record = newRecord()
		assertTrue(store.claim(record.id))

		assertEquals(MediaRunResult.HeldByAnotherRun, sender().run(record.id))
		assertEquals(0, storage.records.size)
		store.release(record.id)

		val settled = store.update(newRecord().id) { it.copy(phase = MediaUploadPhase.DONE) }!!
		assertEquals(MediaRunResult.Stopped, sender().run(settled.id))
		assertEquals(MediaRunResult.Stopped, sender().run(MediaUploadId("missing")))
		assertEquals(0, readplace.records.size)
	}

	@Test
	fun `a confirm cancelled while held is not repeated until the state was read`() = runTest {
		val scenario = Scenario()
		val gate = Gate()
		scenario.confirmGate = gate
		scenario.states += Stub.json(200, MediaUploadFixtures.staged("u1", storageUrl = "unused", withContent = false))
		scenario.install()
		val record = newRecord()

		val first = launch { sender().run(record.id) }
		advanceUntilIdle()
		withContext(Dispatchers.IO) { gate.awaitArrival() }
		first.cancel()
		first.join()
		scenario.confirmGate = null
		gate.release()
		assertTrue(store.get(record.id)!!.confirmSentAt != null)
		assertFalse(store.isClaimed(record.id))

		sender().run(record.id)

		assertEquals(
			listOf("POST /upload/u1/received", "GET /upload/u1", "POST /upload/u1/received"),
			readplace.records.filter { it.path.startsWith("/upload/u1") }.map { "${it.method} ${it.path}" },
		)
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
	}

	@Test
	fun `a run that waits for a connection carries on when one returns, and fails when none does`() = runTest {
		val scenario = Scenario()
		scenario.collections.add(0, Stub.json(503, "{}"))
		scenario.install()
		val record = newRecord()
		var waits = 0

		val result = sender().runUntilSettled(record.id) { waits++; true }

		assertEquals(MediaRunResult.Settled, result)
		assertEquals(1, waits)
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))

		Scenario().apply { collections[0] = Stub.json(503, "{}") }.install()
		val stranded = newRecord()

		assertEquals(MediaRunResult.Settled, sender().runUntilSettled(stranded.id) { false })
		assertEquals(MediaUploadFailure.SHARE_AGAIN, store.get(stranded.id)!!.failure)
	}

	@Test
	fun `a run told to retry again and again pauses longer each time, then gives up`() = runTest {
		Scenario().apply { collections[0] = Stub.json(503, "{}") }.install()
		val record = newRecord()

		val result = sender().runUntilSettled(record.id) { true }

		assertEquals(MediaRunResult.Settled, result)
		assertEquals(MediaUploadFailure.SHARE_AGAIN, store.get(record.id)!!.failure)
		assertEquals(8, readplace.records("/").size)
		assertEquals((30L + 60 + 120 + 240 + 300 + 300 + 300) * 1_000, testScheduler.currentTime)
	}

	@Test
	fun `a job told to retry again and again gives up on its eighth run, as the foreground run does`() = runTest {
		Scenario().apply { collections[0] = Stub.json(503, "{}") }.install()
		val record = newRecord()

		val results = List(8) { sender().runAsJob(record.id) }

		assertEquals(List(7) { MediaRunResult.RetryLater } + MediaRunResult.Settled, results)
		assertEquals(MediaUploadFailure.SHARE_AGAIN, store.get(record.id)!!.failure)
		assertEquals(8, readplace.records("/").size)
	}

	@Test
	fun `a job that settles or stops is not counted against its retries`() = runTest {
		Scenario().install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().runAsJob(record.id))
		assertEquals(0, store.get(record.id)!!.jobRuns)

		val removed = newRecord()
		store.delete(removed.id)
		assertEquals(MediaRunResult.Stopped, sender().runAsJob(removed.id))
	}

	@Test
	fun `a run that finds the claim held says so, and is not counted against the retries`() = runTest {
		Scenario().install()
		val record = newRecord()
		store.claim(record.id)

		assertEquals(MediaRunResult.HeldByAnotherRun, sender().runAsJob(record.id))
		assertEquals(MediaRunResult.HeldByAnotherRun, sender().runUntilSettled(record.id) { true })

		assertEquals(0, store.get(record.id)!!.jobRuns)
		assertEquals(0L, testScheduler.currentTime)
	}

	@Test
	fun `a job whose record is removed during a retried run stops`() = runTest {
		val scenario = Scenario()
		scenario.collections[0] = Stub.json(503, "{}")
		val record = newRecord()
		scenario.onCollection = { store.delete(record.id) }
		scenario.install()

		assertEquals(MediaRunResult.Stopped, sender().runAsJob(record.id))
	}

	@Test
	fun `a lost confirm a job cannot resolve is left for the app to check`() = runTest {
		Scenario().apply { states += Stub.json(503, "{}") }.install()
		val record = stagedRecord(MediaUploadPhase.CONFIRMING, confirmSentAt = 0)
		store.update(record.id) { it.copy(jobRuns = 7) }

		assertEquals(MediaRunResult.Stopped, sender().runAsJob(record.id))
		assertEquals(MediaUploadPhase.CONFIRMING, phaseOf(record))
	}

	@Test
	fun `a lost confirm the run cannot resolve is left for the app to check`() = runTest {
		Scenario().apply { states += Stub.json(503, "{}") }.install()
		val record = stagedRecord(MediaUploadPhase.CONFIRMING, confirmSentAt = 0)

		val result = sender().runUntilSettled(record.id) { false }

		assertEquals(MediaRunResult.RetryLater, result)
		val kept = store.get(record.id)!!
		assertEquals(MediaUploadPhase.CONFIRMING, kept.phase)
		assertEquals(0L, kept.confirmSentAt)
	}

	@Test
	fun `a refresh the token endpoint cannot answer keeps the record for the host to retry`() = runTest {
		for (tokenAnswer in listOf(Stub.json(503, "{}"), Stub.json(200, "{}"))) {
			Scenario().apply {
				collections[0] = Stub.json(401, "{}")
				this.tokenAnswer = tokenAnswer
			}.install()
			val record = newRecord()

			assertEquals(MediaRunResult.RetryLater, sender().run(record.id))

			assertEquals(record, store.get(record.id))
			assertFalse(store.isClaimed(record.id))
		}
	}

	@Test
	fun `a storage connection that fails confirms first`() = runTest {
		val scenario = Scenario()
		scenario.stages += Stub.json(200, MediaUploadFixtures.staged("u1", storageUrl = "http://127.0.0.1:1/bucket"))
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(listOf("GET /", "GET /upload", "POST /upload", "POST /upload/u1/received"), readplace.records.map { "${it.method} ${it.path}" })
		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
	}

	@Test
	fun `no connection before staging keeps the record`() = runTest {
		val record = newRecord()

		assertEquals(MediaRunResult.RetryLater, sender(baseUrl = "http://127.0.0.1:1").run(record.id))

		assertEquals(record, store.get(record.id))
	}

	@Test
	fun `a collection that still answers 401 after the refresh asks the reader to sign in`() = runTest {
		Scenario().apply { collections[0] = Stub.json(401, "{}") }.install()
		val record = newRecord()

		sender().run(record.id)

		assertEquals(MediaUploadFailure.SIGN_IN_AGAIN, store.get(record.id)!!.failure)
		assertEquals(1, readplace.records("/oauth/token").size)
	}

	@Test
	fun `a confirm whose refresh is refused asks the reader to sign in`() = runTest {
		val scenario = Scenario()
		scenario.confirms[0] = Stub.json(401, "{}")
		scenario.tokenAnswer = Stub.json(400, """{"error":"invalid_grant"}""")
		scenario.install()
		val record = newRecord()

		sender().run(record.id)

		val failed = store.get(record.id)!!
		assertEquals(MediaUploadFailure.SIGN_IN_AGAIN, failed.failure)
		assertNull(failed.confirmSentAt)
	}

	@Test
	fun `a session that changed during a refresh stops the run and writes nothing`() = runTest {
		val tokens = MediaUploadFixtures.signedInStore("stale")
		val oauth = MediaUploadFixtures.oauth(readplace.baseUrl, tokens)
		val scenario = Scenario()
		scenario.collections[0] = Stub.json(401, "{}")
		scenario.onCollection = {
			oauth.endSession()
			tokens.save(OAuthTokens(AccessToken("second-reader"), RefreshToken("second-refresh")))
		}
		scenario.install()
		val record = newRecord()
		val io = StandardTestDispatcher(testScheduler)
		val sender = SendMediaFile(
			store, MediaUploadFixtures.api(readplace.baseUrl, io, tokens, oauth), StorageUpload(NativeCleartextPolicy(setOf(storage.host)), io),
			files, io, now = { testScheduler.currentTime }, recordSave = {},
		)

		assertEquals(MediaRunResult.Stopped, sender.run(record.id))

		assertEquals(record, store.get(record.id))
		assertEquals(0, readplace.records("/oauth/token").size)
	}

	@Test
	fun `a record removed while it was staged sends no body`() = runTest {
		val record = newRecord()
		Scenario().apply { onStage = { store.delete(record.id) } }.install()

		assertEquals(MediaRunResult.Stopped, sender().run(record.id))

		assertEquals(0, storage.records.size)
		assertNull(store.get(record.id))
	}

	private class PurgeSpy {
		val steps = mutableListOf<String>()
	}

	private fun purgeFor(spy: PurgeSpy) = MediaUploadPurge(
		store = store,
		stopHosts = { spy.steps += "hosts" },
		clearNotices = { spy.steps += "notices" },
	)

	@Test
	fun `signing out while the file is sending leaves no record and sends no confirm`() = runTest {
		val spy = PurgeSpy()
		val scenario = Scenario()
		scenario.onStorage = { purgeFor(spy).purgeAll() }
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Stopped, sender().run(record.id))

		assertEquals(listOf("hosts", "notices"), spy.steps)
		assertTrue(store.records.isEmpty())
		assertTrue(folder.root.resolve("media-uploads").listFiles().orEmpty().isEmpty())
		assertTrue(readplace.records.none { it.path.endsWith("/received") })
		assertEquals(0, saves)
	}

	@Test
	fun `signing out while the confirm is out leaves no record and records no save`() = runTest {
		val spy = PurgeSpy()
		val scenario = Scenario()
		scenario.onConfirm = { purgeFor(spy).purgeAll() }
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Stopped, sender().run(record.id))

		assertEquals(listOf("hosts", "notices"), spy.steps)
		assertTrue(store.records.isEmpty())
		assertTrue(folder.root.resolve("media-uploads").listFiles().orEmpty().isEmpty())
		assertEquals(0, saves)
	}

	private fun stagedWithItem(itemHref: String): Stub =
		Stub.json(200, MediaUploadFixtures.staged("u1", storageUrl = "${storage.baseUrl}/bucket", itemHref = itemHref))

	@Test
	fun `a saved upload keeps the link the server gives for its item`() = runTest {
		val scenario = Scenario()
		scenario.stages += stagedWithItem("/upload/u1/item")
		scenario.items += Stub.json(200, MediaUploadFixtures.uploadedItem("u1"))
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(
			listOf("GET /", "GET /upload", "POST /upload", "POST /upload/u1/received", "GET /upload/u1/item"),
			readplace.records.map { "${it.method} ${it.path}" },
		)
		assertEquals(SirenLink(rel = listOf("related"), href = "/queue/abc/view", title = "Open it"), store.get(record.id)!!.openLink)
	}

	@Test
	fun `a saved upload is shown as saved only once its link is known`() = runTest {
		val scenario = Scenario()
		scenario.stages += stagedWithItem("/upload/u1/item")
		scenario.items += Stub.json(200, MediaUploadFixtures.uploadedItem("u1"))
		scenario.install()
		val record = newRecord()
		val linksWhenDone = mutableListOf<SirenLink?>()
		val watching = launch(UnconfinedTestDispatcher(testScheduler)) {
			store.snapshots.collect { snapshot ->
				snapshot.records.filter { it.phase == MediaUploadPhase.DONE }.forEach { linksWhenDone += it.openLink }
			}
		}

		sender().run(record.id)
		watching.cancel()

		assertEquals(listOf("Open it"), linksWhenDone.map { it?.title }.distinct())
	}

	@Test
	fun `a lost confirm the server says is saved keeps its item's link too`() = runTest {
		val scenario = Scenario()
		scenario.states += Stub.redirect("/queue")
		scenario.items += Stub.json(200, MediaUploadFixtures.uploadedItem("u0"))
		scenario.install()
		val record = stagedRecord(MediaUploadPhase.CONFIRMING, confirmSentAt = 0)
		store.update(record.id) { it.copy(itemHref = "/upload/u0/item") }

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals("Open it", store.get(record.id)!!.openLink?.title)
	}

	@Test
	fun `a saved upload whose item cannot be read is saved without a link`() = runTest {
		for ((itemHref, answer) in listOf(
			"/upload/u1/item" to Stub.json(500, "{}"),
			"/upload/u1/item" to Stub.json(200, MediaUploadFixtures.staged("u1", storageUrl = "unused")),
			"/upload/u1/item" to Stub.json(200, "not json"),
			"mailto:u1" to Stub.json(200, MediaUploadFixtures.uploadedItem("u1")),
			"http://127.0.0.1:1/upload/u1/item" to Stub.json(200, MediaUploadFixtures.uploadedItem("u1")),
		)) {
			val scenario = Scenario()
			scenario.stages += stagedWithItem(itemHref)
			scenario.items += answer
			scenario.install()
			val record = newRecord()

			assertEquals(MediaRunResult.Settled, sender().run(record.id))

			assertEquals(MediaUploadPhase.DONE, phaseOf(record))
			assertNull(store.get(record.id)!!.openLink)
		}
		assertEquals(5, saves)
	}

	@Test
	fun `a session that cannot be refreshed leaves a saved upload saved, without a link`() = runTest {
		val scenario = Scenario()
		scenario.stages += stagedWithItem("/upload/u1/item")
		scenario.items += Stub.json(401, "{}")
		scenario.tokenAnswer = Stub.json(503, "{}")
		scenario.install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertEquals(MediaUploadPhase.DONE, phaseOf(record))
		assertNull(store.get(record.id)!!.openLink)
	}

	@Test
	fun `a server without the link is not asked`() = runTest {
		Scenario().install()
		val record = newRecord()

		assertEquals(MediaRunResult.Settled, sender().run(record.id))

		assertTrue(readplace.records.none { it.path.endsWith("/item") })
		assertNull(store.get(record.id)!!.openLink)
	}

	private fun stagedForm(): String = String(readplace.records.single { it.path == "/upload" && it.method == "POST" }.body)

	@Test
	fun `the start names the readlists the upload was created with`() = runTest {
		Scenario().apply { entries[0] = Stub.json(200, MediaUploadFixtures.entry(withReadlists = true)) }.install()

		sender().run(newRecord(readlists = setOf("/readlist/work", "/readlist/books")).id)

		assertEquals("fileName=Dune.epub&byteLength=5000&readlists=%2Freadlist%2Fbooks+%2Freadlist%2Fwork", stagedForm())
	}

	@Test
	fun `a reader who was never asked sends the field's own empty value`() = runTest {
		Scenario().apply { entries[0] = Stub.json(200, MediaUploadFixtures.entry(withReadlists = true)) }.install()

		sender().run(newRecord().id)

		assertEquals("fileName=Dune.epub&byteLength=5000&readlists=", stagedForm())
	}

	@Test
	fun `a server without the field is sent nothing`() = runTest {
		Scenario().install()

		sender().run(newRecord(readlists = setOf("/readlist/work")).id)

		assertEquals("fileName=Dune.epub&byteLength=5000", stagedForm())
	}
}

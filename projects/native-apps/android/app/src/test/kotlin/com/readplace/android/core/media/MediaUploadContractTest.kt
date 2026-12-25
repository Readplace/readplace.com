package com.readplace.android.core.media

import com.readplace.android.RecordingServer
import com.readplace.android.RecordingServer.Gate
import com.readplace.android.RecordingServer.Stub
import com.readplace.android.core.MediaUploadDecoding
import com.readplace.android.core.SirenAction
import com.readplace.android.core.StagedUpload
import com.readplace.android.core.UploadRefused
import com.readplace.android.core.UploadState
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import java.net.URLDecoder
import java.util.concurrent.atomic.AtomicInteger

class MediaUploadContractTest {
	@get:Rule
	val server = RecordingServer()

	private fun stageAction(): SirenAction =
		MediaUploadDecoding.entry(Json.parseToJsonElement(MediaUploadFixtures.entry()))!!.stage

	private fun staged(id: String = "u1"): StagedUpload =
		MediaUploadDecoding.staged(Json.parseToJsonElement(MediaUploadFixtures.staged(id, storageUrl = "https://storage.example")))!!

	private inline fun <reified T : Throwable> failure(block: () -> Unit): T {
		try {
			block()
		} catch (error: Throwable) {
			if (error is T) return error
			throw error
		}
		fail("expected ${T::class.simpleName}")
		error("unreachable")
	}

	@Test
	fun `the collection's upload link is found, and a collection without one gives null`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, MediaUploadFixtures.collection(uploadHref = "/upload"))
				"/none" -> Stub.json(200, MediaUploadFixtures.collection(uploadHref = null))
				else -> Stub.json(404, "{}")
			}
		}
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))

		assertEquals("/upload", api.loadReadlist().uploadHref)
		assertNull(api.loadReadlist("/none").uploadHref)
	}

	@Test
	fun `all three kinds decode with their extensions, ceilings and the allowance`() = runTest {
		server.handle { Stub.json(200, MediaUploadFixtures.entry()) }
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))

		val entry = api.uploadEntry("/upload")

		assertEquals(listOf("book", "audio", "video"), entry.kinds.map { it.name })
		assertEquals(listOf(".mp3", ".m4a"), entry.kinds[1].extensions)
		assertEquals(2_147_483_648L, entry.kinds[2].ceilingBytes)
		assertEquals("2 GB", entry.kinds[2].ceilingLabel)
		assertEquals("Video: MP4, up to 2 GB.", entry.kinds[2].description)
		assertEquals(MediaUploadFixtures.ALLOWANCE, entry.transcriptAllowance)
		assertEquals(1250L, entry.transcriptAllowanceSeconds)
		assertEquals("stage-upload", entry.stage.name)
	}

	@Test
	fun `a kind with no ceiling is dropped and the rest are kept, and the allowance number is optional`() {
		val noCeiling = """{ "name": "video", "description": "Video", "accepts": { "video/mp4": [".mp4"] }, "ceilingLabel": "2 GB" }"""
		val json = MediaUploadFixtures.entry(kinds = listOf(MediaUploadFixtures.BOOK_KIND, noCeiling), allowanceSeconds = null)

		val entry = MediaUploadDecoding.entry(Json.parseToJsonElement(json))!!

		assertEquals(listOf("book"), entry.kinds.map { it.name })
		assertNull(entry.transcriptAllowanceSeconds)
	}

	@Test
	fun `an entry with no stage-upload action decodes to null`() {
		assertNull(MediaUploadDecoding.entry(Json.parseToJsonElement("""{ "class": ["upload"], "properties": {}, "actions": [] }""")))
		assertNull(MediaUploadDecoding.entry(Json.parseToJsonElement("[]")))
	}

	@Test
	fun `stage posts the exact file name, spaces, accents and emoji included`() = runTest {
		server.handle { Stub.json(200, MediaUploadFixtures.staged("u1", storageUrl = "https://storage.example")) }
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))
		val name = "Café notes 🎧 — part 2.m4a"

		val staged = api.stageUpload(stageAction(), fileName = name, byteLength = 1234, readlists = emptySet())

		val body = String(server.records.single().body, Charsets.UTF_8)
		val fields = body.split("&").associate { pair ->
			val (key, value) = pair.split("=", limit = 2)
			key to URLDecoder.decode(value, "UTF-8")
		}
		assertEquals(mapOf("fileName" to name, "byteLength" to "1234"), fields)
		assertEquals("/upload/u1", staged.selfHref)
		assertEquals("/upload/u1/received", staged.confirm.href)
		assertEquals(listOf("success_action_status", "key", "Policy", "file"), staged.content!!.fields!!.map { it.name })
	}

	@Test
	fun `a capture flow's raw PUT of the same name is not a storage form`() {
		val json = """{ "class": ["upload-staged"], "links": [{ "rel": ["self"], "href": "/upload/u1" }], "actions": [
			{ "name": "upload-content", "href": "https://storage.example", "method": "PUT", "type": "text/html" },
			{ "name": "confirm-received", "href": "/upload/u1/received", "method": "POST" } ] }"""

		val staged = MediaUploadDecoding.staged(Json.parseToJsonElement(json))!!

		assertNull(staged.content)
	}

	@Test
	fun `a staged answer with no self link or no confirm decodes to null`() {
		val noSelf = """{ "class": ["upload-staged"], "links": [], "actions": [{ "name": "confirm-received", "href": "/c", "method": "POST" }] }"""
		val noConfirm = """{ "class": ["upload-staged"], "links": [{ "rel": ["self"], "href": "/upload/u1" }], "actions": [] }"""

		assertNull(MediaUploadDecoding.staged(Json.parseToJsonElement(noSelf)))
		assertNull(MediaUploadDecoding.staged(Json.parseToJsonElement(noConfirm)))
		assertNull(MediaUploadDecoding.staged(Json.parseToJsonElement("1")))
	}

	@Test
	fun `a 303 from confirm is accepted and is not followed`() = runTest {
		server.handle { Stub.redirect("/queue") }
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))

		api.confirmUpload(staged().confirm)

		assertEquals(listOf("/upload/u1/received"), server.records.map { it.path })
		assertEquals("POST", server.records.single().method)
		assertEquals("Bearer access-1", server.records.single().header("Authorization"))
	}

	@Test
	fun `409, 413 and 422 keep their status, code and messages`() = runTest {
		val answers = mapOf(
			409 to "upload_not_received",
			413 to "upload_too_large",
			422 to "transcript-quota",
		)
		for ((status, code) in answers) {
			server.handle { Stub.json(status, MediaUploadFixtures.refusal(code, "Refused $code")) }
			val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))

			val refused = failure<UploadRefused> { api.confirmUpload(staged().confirm) }

			assertEquals(status, refused.status)
			assertEquals(code, refused.code)
			assertEquals(listOf("Refused $code"), refused.messages.map { it.plainText })
		}
	}

	@Test
	fun `a book quota keeps its retry instant`() = runTest {
		server.handle { Stub.json(422, MediaUploadFixtures.refusal("book-quota", "Come back tomorrow", retryAt = "2026-12-14T00:00:00.000Z")) }
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))

		val refused = failure<UploadRefused> { api.confirmUpload(staged().confirm) }

		assertEquals("2026-12-14T00:00:00.000Z", refused.retryAt)
	}

	@Test
	fun `a 403 with no code keeps its messages`() = runTest {
		server.handle { Stub.json(403, MediaUploadFixtures.refusal(code = null, message = "Your account is locked.")) }
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))

		val refused = failure<UploadRefused> { api.stageUpload(stageAction(), fileName = "a.epub", byteLength = 1, readlists = emptySet()) }

		assertEquals(403, refused.status)
		assertNull(refused.code)
		assertEquals("Your account is locked.", refused.message)
	}

	@Test
	fun `an entry the server refuses keeps its status`() = runTest {
		server.handle { Stub.json(500, "not json") }
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))

		val refused = failure<UploadRefused> { api.uploadEntry("/upload") }

		assertEquals(500, refused.status)
		assertTrue(refused.messages.isEmpty())
		assertEquals("Upload refused (500).", refused.message)
	}

	@Test
	fun `a 401 refreshes once and repeats the confirm`() = runTest {
		val attempts = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/oauth/token" -> Stub.json(200, MediaUploadFixtures.tokenResponse("fresh"))
				else -> if (attempts.incrementAndGet() == 1) Stub.json(401, "{}") else Stub.redirect("/queue")
			}
		}
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler), MediaUploadFixtures.signedInStore("stale"))

		api.confirmUpload(staged().confirm)

		assertEquals(2, attempts.get())
		assertEquals(1, server.records("/oauth/token").size)
		assertEquals("Bearer fresh", server.records("/upload/u1/received").last().header("Authorization"))
	}

	@Test
	fun `the staged link reports staged, accepted, failed and gone`() = runTest {
		val answers = mutableListOf(
			Stub.json(200, MediaUploadFixtures.staged("u1", storageUrl = "https://storage.example", withContent = false)),
			Stub.redirect("/queue"),
			Stub.json(422, MediaUploadFixtures.refusal("upload_failed", "That file could not be processed.")),
			Stub.json(404, MediaUploadFixtures.refusal("upload_session_not_found", "Gone")),
			Stub.json(500, "{}"),
		)
		server.handle { synchronized(answers) { answers.removeAt(0) } }
		val api = MediaUploadFixtures.api(server.baseUrl, StandardTestDispatcher(testScheduler))

		val first = api.uploadState("/upload/u1")
		assertTrue(first is UploadState.Staged)
		assertNull((first as UploadState.Staged).upload.content)
		assertEquals(UploadState.Accepted, api.uploadState("/upload/u1"))
		val failed = api.uploadState("/upload/u1")
		assertEquals("upload_failed", (failed as UploadState.Failed).refusal.code)
		assertEquals(UploadState.Gone, api.uploadState("/upload/u1"))
		assertEquals(500, failure<UploadRefused> { api.uploadState("/upload/u1") }.status)
		assertEquals(5, server.records.size)
	}

	@Test
	fun `cancelling the coroutine cancels a held confirm`() = runBlocking {
		val gate = Gate()
		server.handle { gate.holding(Stub.redirect("/queue")) }
		val api = MediaUploadFixtures.api(server.baseUrl, Dispatchers.IO)

		val confirm = async(Dispatchers.IO, start = CoroutineStart.DEFAULT) { api.confirmUpload(staged().confirm) }
		withContext(Dispatchers.IO) { gate.awaitArrival() }
		confirm.cancel()
		confirm.join()
		gate.release()

		assertTrue(confirm.isCancelled)
		assertNotNull(server.records.singleOrNull())
	}
}

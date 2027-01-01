package com.readplace.android.share

import com.readplace.android.RecordingServer
import com.readplace.android.RecordingServer.Stub
import com.readplace.android.core.AccessToken
import com.readplace.android.core.AppConfig
import com.readplace.android.core.AuthEvent
import com.readplace.android.core.AuthReason
import com.readplace.android.core.AuthSurface
import com.readplace.android.core.CapturedPage
import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.HtmlCapturing
import com.readplace.android.core.InMemoryAuthRecordStorage
import com.readplace.android.core.InMemoryReaderChoiceStorage
import com.readplace.android.core.NativeAuthRecords
import com.readplace.android.core.NativeProof
import com.readplace.android.core.NativeRefreshRecovery
import com.readplace.android.core.OAuth
import com.readplace.android.core.OAuthTokens
import com.readplace.android.core.Readlist
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.RefreshToken
import com.readplace.android.core.ServerEndpoints
import com.readplace.android.core.ServerMessage
import com.readplace.android.core.ShareTarget
import com.readplace.android.core.SharedArticlesDrop
import com.readplace.android.core.SirenLink
import com.readplace.android.core.SirenAction
import com.readplace.android.core.TokenKey
import com.readplace.android.core.TokenStorage
import com.readplace.android.core.TokenStore
import com.readplace.android.core.UnseenSave
import com.readplace.android.core.UploadJob
import com.readplace.android.core.UploadJobStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Cache
import okhttp3.CacheControl
import okhttp3.OkHttpClient
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.AEADBadTagException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds

/**
 * End-to-end coverage of the share-save journey: [SaveSharedPage.run] drives the
 * real list → save → readlist decision tree through the production API, token and
 * upload-queue types, with the page capture faked by [FakeHtmlCaptor] and the
 * network by [RecordingServer].
 */
class SaveSharedPageTest {
	@get:Rule
	val server = RecordingServer()

	@get:Rule
	val temporaryFolder = TemporaryFolder()

	/** A [TokenStorage] holding its values in memory. Reads of a key listed in
	 * [unreadable] fail with the given error — the device condition (a keystore
	 * that cannot be decrypted) no plain JVM test could otherwise reproduce. */
	private class InMemoryTokenStorage(
		private val unreadable: Map<TokenKey, Throwable> = emptyMap(),
	) : TokenStorage {
		private val stored = mutableMapOf<TokenKey, String>()

		override fun readValue(key: TokenKey): Result<String?> {
			val failure = unreadable[key]
			if (failure != null) return Result.failure(failure)
			return Result.success(stored[key])
		}

		override fun setValue(key: TokenKey, value: String) {
			stored[key] = value
		}

		override fun removeValue(key: TokenKey) {
			stored.remove(key)
		}
	}

	/** A test double for [HtmlCapturing] that returns a canned [CapturedPage] and
	 * records the URLs it was asked to capture — no real WebView involved.
	 * [renderTakes] models a render that runs long. */
	private class FakeHtmlCaptor(
		private val page: CapturedPage,
		private val renderTakes: Duration = Duration.ZERO,
	) : HtmlCapturing {
		val capturedUrls = mutableListOf<String>()

		override suspend fun capture(url: String): CapturedPage {
			capturedUrls += url
			delay(renderTakes)
			return page
		}
	}

	private class MultipartPart(val name: String?, val filename: String?, val body: ByteArray) {
		val text: String get() = String(body, Charsets.UTF_8)
	}

	private fun loggedInStore(access: String = "access-1"): TokenStore {
		val store = TokenStore(InMemoryTokenStorage())
		store.save(OAuthTokens(AccessToken(access), RefreshToken("refresh-1")))
		return store
	}

	private fun plainOAuth(store: TokenStore) =
		OAuth(endpoints = ServerEndpoints(server.baseUrl), store = store, http = OkHttpClient(), nativeUserAgent = USER_AGENT)

	private class RecordedCredentials(val records: NativeAuthRecords, val store: TokenStore, val oauth: OAuth)

	private fun recordedCredentials(signedIn: Boolean): RecordedCredentials {
		val legacy = InMemoryTokenStorage()
		val records = NativeAuthRecords(InMemoryAuthRecordStorage(), legacy)
		if (signedIn) records.replace(OAuthTokens(AccessToken("access-1"), RefreshToken("refresh-1")))
		val store = TokenStore(legacy, records)
		val recovery = NativeRefreshRecovery(
			ServerEndpoints(server.baseUrl), records, OkHttpClient(), NativeProof { "test-proof" }, "117", AuthSurface.APP,
		)
		return RecordedCredentials(records, store, OAuth(ServerEndpoints(server.baseUrl), store, OkHttpClient(), USER_AGENT, recovery))
	}

	private fun journal(records: NativeAuthRecords) =
		records.read().diagnostics.map { listOf(it.event.event, it.event.surface, it.event.reason, it.permit) }

	private fun TestScope.api(
		store: TokenStore,
		oauth: OAuth = plainOAuth(store),
		cache: Cache? = null,
		ioDispatcher: CoroutineDispatcher = StandardTestDispatcher(testScheduler),
	): ReadplaceApi =
		ReadplaceApi(
			baseUrl = server.baseUrl,
			client = OkHttpClient.Builder().followRedirects(false)
				.apply { if (cache != null) cache(cache) }
				.build(),
			oauth = oauth,
			nativeUserAgent = USER_AGENT,
			requestLanguage = { "en-US" },
			ioDispatcher = ioDispatcher,
		)

	private fun TestScope.jobStore(container: File): UploadJobStore =
		UploadJobStore(filesRoot = container, io = StandardTestDispatcher(testScheduler))

	/** Every save shares the same shape: the readlist, and a URL-only save that
	 * answers 201. Anything else — including a content upload, which this journey
	 * never makes — lands in the 404 arm and fails loudly. */
	private fun serveReadlistAndSave(
		messagesJson: String? = null,
		readlistsJson: String? = null,
		saveStatus: Int = 201,
		extra: (RecordingServer.Record) -> Stub? = { null },
	) {
		server.handle { record ->
			extra(record) ?: when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (record.method == "POST") {
						if (saveStatus == 201) {
							Stub.json(201, Fixtures.article(id = "url-saved"))
						} else {
							Stub.json(saveStatus, "{}")
						}
					} else {
						Stub.json(
							200,
							Fixtures.collection(
								listOf(Fixtures.article(id = "a1")),
								messagesJson = messagesJson,
								readlistsJson = readlistsJson,
							),
						)
					}
				else -> Stub.json(404, "{}")
			}
		}
	}

	private fun TestScope.makeSaver(
		store: TokenStore,
		captor: HtmlCapturing,
		container: File,
		stillSavingAfter: Duration = 4.seconds,
		cache: Cache? = null,
		ioDispatcher: CoroutineDispatcher = StandardTestDispatcher(testScheduler),
		shareTarget: ShareTarget = ShareTarget(InMemoryReaderChoiceStorage()),
		readlistChooser: ReadlistChooser = ReadlistChooser { emptySet() },
		oauth: OAuth = plainOAuth(store),
	): SaveSharedPage =
		SaveSharedPage(
			store = store,
			api = api(store, oauth = oauth, cache = cache, ioDispatcher = ioDispatcher),
			oauth = oauth,
			captor = captor,
			jobs = jobStore(container),
			unseenSave = UnseenSave(container),
			shareTarget = shareTarget,
			readlistChooser = readlistChooser,
			clock = Clock.fixed(NOW, ZoneOffset.UTC),
			translations = EnUsTranslations,
			stillSavingAfter = stillSavingAfter,
		)

	private suspend fun awaitArrival(gate: RecordingServer.Gate) = withContext(Dispatchers.IO) { gate.awaitArrival() }

	private fun saveArticleActionJson(href: String): String =
		"""{ "name": "save-article", "href": "$href", "method": "POST", "type": "application/json", "fields": [{ "name": "url", "type": "url" }] }"""

	private fun movableCollection(saveArticleHref: String, withSaveContent: Boolean = true): String {
		val saveContent =
			if (withSaveContent) {
				""", { "name": "save-content", "href": "/queue/save-content", "method": "POST", "type": "multipart/form-data", "fields": [] }"""
			} else {
				""
			}
		return Fixtures.collection(listOf(Fixtures.article("a1")), actionsJson = saveArticleActionJson(saveArticleHref) + saveContent)
	}

	private fun cacheableCollection(saveArticleHref: String): Stub =
		Stub(
			200,
			headers = mapOf(
				"Content-Type" to AppConfig.SIREN_MEDIA_TYPE,
				"Cache-Control" to "private, max-age=3600",
				"Vary" to "Accept, Authorization",
			),
			body = movableCollection(saveArticleHref).toByteArray(Charsets.UTF_8),
		)

	private fun urlOnlyPosts(): List<RecordingServer.Record> =
		server.records("/queue").filter { it.method == "POST" }

	private fun TestScope.queuedJobs(container: File): List<UploadJob> =
		jobStore(container).loadAll(now = Instant.MAX)

	private fun assertUploadedNothing() {
		val uploads = server.records.filter { it.header("Content-Type")?.startsWith("multipart/") == true }
		assertEquals("the share target stages content locally; the app is what uploads it", 0, uploads.size)
	}

	private fun TestScope.stagedParts(job: UploadJob, container: File): List<MultipartPart> {
		val ready = job.state as? UploadJob.State.Ready ?: throw AssertionError("expected a ready job, got ${job.state}")
		return multipartParts(ready.contentType, jobStore(container).bytesFile(job).readBytes())
	}

	/** Splits a `multipart/form-data` body back into its parts, byte-preserving
	 * through ISO-8859-1 so a binary content part survives the round trip. */
	private fun multipartParts(contentType: String, body: ByteArray): List<MultipartPart> {
		val delimiter = "--${contentType.substringAfter("boundary=")}"
		val segments = String(body, Charsets.ISO_8859_1).split(delimiter).drop(1)
		return segments.filter { it != "--\r\n" }.map { segment ->
			val chunk = segment.removePrefix("\r\n")
			val headerEnd = chunk.indexOf("\r\n\r\n")
			val headers = chunk.substring(0, headerEnd)
			val content = chunk.substring(headerEnd + 4).removeSuffix("\r\n")
			MultipartPart(
				name = Regex("; name=\"([^\"]*)\"").find(headers)?.groupValues?.get(1),
				filename = Regex("; filename=\"([^\"]*)\"").find(headers)?.groupValues?.get(1),
				body = content.toByteArray(Charsets.ISO_8859_1),
			)
		}
	}

	private fun part(parts: List<MultipartPart>, name: String): MultipartPart? = parts.firstOrNull { it.name == name }

	private fun postedUrl(record: RecordingServer.Record): String? =
		Json.parseToJsonElement(String(record.body, Charsets.UTF_8)).jsonObject["url"]?.jsonPrimitive?.content

	private fun postedReadlists(record: RecordingServer.Record): List<String>? =
		Json.parseToJsonElement(String(record.body, Charsets.UTF_8)).jsonObject["readlists"]
			?.jsonArray
			?.map { it.jsonPrimitive.content }

	/** A chooser that records the rows it was offered and answers a canned set of
	 * ticked extras. */
	private class RecordingChooser(private val answer: Set<Readlist>) : ReadlistChooser {
		var invocations = 0
		var offered: List<SharedArticlesDrop> = emptyList()

		override suspend fun choose(drops: List<SharedArticlesDrop>): Set<Readlist> {
			invocations += 1
			offered = drops
			return answer
		}
	}

	private fun readlist(label: String, href: String) = Readlist(label = label, href = href, isCurrent = false)

	private fun TestScope.chooserSaver(
		shareTarget: ShareTarget,
		readlistChooser: ReadlistChooser,
		saveStatus: Int = 201,
		readlistsJson: String? = Fixtures.READLISTS,
	): SaveSharedPage {
		serveReadlistAndSave(readlistsJson = readlistsJson, saveStatus = saveStatus)
		return makeSaver(
			store = loggedInStore(),
			captor = FakeHtmlCaptor(page = html()),
			container = temporaryFolder.newFolder("files"),
			shareTarget = shareTarget,
			readlistChooser = readlistChooser,
		)
	}

	@Test
	fun `a first share asks once and files into the chosen extras as a sorted readlists array`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		val chooser = RecordingChooser(setOf(readlist("Later", "/queue?queue=later"), readlist("Work", "/queue?queue=work")))
		val saver = chooserSaver(shareTarget, chooser)

		saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals("the reader is asked exactly once", 1, chooser.invocations)
		assertEquals(
			"mainline is offered locked; both extras are offered",
			listOf("All", "Work", "Later"),
			chooser.offered.map { it.label },
		)
		assertEquals(
			"the save carries the chosen extras, sorted, with mainline (the root) subtracted",
			listOf("/queue?queue=later", "/queue?queue=work"),
			postedReadlists(urlOnlyPosts().single()),
		)
		assertTrue(shareTarget.isDecided)
		assertEquals(setOf("/queue?queue=work", "/queue?queue=later"), shareTarget.hrefs)
	}

	@Test
	fun `a Done with no extras is an answer, sends no readlists, and is not asked again`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		val chooser = RecordingChooser(emptySet())
		val saver = chooserSaver(shareTarget, chooser)

		saver.run(url = "https://example.com/a", fallbackTitle = null, sharedPdf = null)
		saver.run(url = "https://example.com/b", fallbackTitle = null, sharedPdf = null)

		assertEquals("Done with nothing ticked is a complete answer, so the reader is asked only once", 1, chooser.invocations)
		assertTrue("an empty Done still decides the choice", shareTarget.isDecided)
		assertEquals(listOf<List<String>?>(null, null), urlOnlyPosts().map { postedReadlists(it) })
	}

	@Test
	fun `an already-decided reader is not asked and their stored extras are sent`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		shareTarget.record(setOf("/queue?queue=work"))
		val chooser = RecordingChooser(setOf(readlist("Later", "/queue?queue=later")))
		val saver = chooserSaver(shareTarget, chooser)

		saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals("an answered reader is never re-asked", 0, chooser.invocations)
		assertEquals(listOf("/queue?queue=work"), postedReadlists(urlOnlyPosts().single()))
	}

	@Test
	fun `a collection with only mainline saves without asking or recording an answer`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		val chooser = RecordingChooser(emptySet())
		// Only mainline, sitting at the root: nowhere else a share could drop.
		val saver = chooserSaver(shareTarget, chooser, readlistsJson = """{ "label": "All", "rel": "current", "href": "/queue" }""")

		saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals("only mainline: no chooser", 0, chooser.invocations)
		assertFalse("only mainline: no answer recorded", shareTarget.isDecided)
		assertNull(postedReadlists(urlOnlyPosts().single()))
	}

	@Test
	fun `a collection advertising no readlists saves without asking`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		val chooser = RecordingChooser(emptySet())
		val saver = chooserSaver(shareTarget, chooser, readlistsJson = null)

		saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(0, chooser.invocations)
		assertFalse(shareTarget.isDecided)
		assertNull(postedReadlists(urlOnlyPosts().single()))
	}

	@Test
	fun `the answer is persisted before the save, so a save failure still retains it`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		val chooser = RecordingChooser(setOf(readlist("Work", "/queue?queue=work")))
		val saver = chooserSaver(shareTarget, chooser, saveStatus = 500)

		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertTrue("the save failed", outcome is SaveSharedOutcome.Failed)
		assertTrue("but the chosen answer was persisted before the save request", shareTarget.isDecided)
		assertEquals(setOf("/queue?queue=work"), shareTarget.hrefs)
	}

	@Test
	fun `stored extras the discovery no longer advertises are still sent`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		shareTarget.record(setOf("/queue?queue=work", "/queue?queue=deleted"))
		val saver = chooserSaver(shareTarget, RecordingChooser(emptySet()))

		saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(
			"a stored href the server no longer lists is still sent — the server filters to owned readlists",
			listOf("/queue?queue=deleted", "/queue?queue=work"),
			postedReadlists(urlOnlyPosts().single()),
		)
	}

	@Test
	fun `a fresh store instance answers with an earlier share's recorded choice`() = runTest {
		val storage = InMemoryReaderChoiceStorage()
		ShareTarget(storage).record(setOf("/queue?queue=work"))
		val chooser = RecordingChooser(emptySet())
		// A brand-new store over the same storage, as a later share process would build.
		val saver = chooserSaver(ShareTarget(storage), chooser)

		saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals("the prior process's answer is read back, so no re-ask", 0, chooser.invocations)
		assertEquals(listOf("/queue?queue=work"), postedReadlists(urlOnlyPosts().single()))
	}

	@Test
	fun `chooser cancellation is not an empty answer`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		val saver = chooserSaver(shareTarget, ReadlistChooser { throw CancellationException("share dismissed") })

		try {
			saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)
			fail("cancellation should propagate, not resolve as an empty Done")
		} catch (_: CancellationException) {
		}

		assertFalse("a cancelled chooser records no answer", shareTarget.isDecided)
	}

	private fun html(html: String = "<html>hi</html>", title: String? = "Captured"): CapturedPage =
		CapturedPage.Html(html = html, title = title, mainFrameHttpError = null)

	@Test
	fun `saves the link first then leaves the capture ready for the app`() = runTest {
		val store = loggedInStore(access = "access-1")
		val captor = FakeHtmlCaptor(page = html(html = "<html><body>hi</body></html>"))
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = captor, container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(listOf("https://example.com/post"), captor.capturedUrls)

		val saveRecords = urlOnlyPosts()
		assertEquals("the link is saved with one URL-only POST", 1, saveRecords.size)
		val saved = saveRecords.single()
		assertEquals("https://example.com/post", postedUrl(saved))
		assertEquals(
			"the share-target save must carry the Android client header so the server records onboarding step 2",
			AppConfig.CLIENT_ANDROID,
			saved.header("X-Readplace-Client"),
		)
		assertUploadedNothing()

		val job = queuedJobs(container).single()
		assertEquals("the app keys the upload on the link the reader saved", "https://example.com/post", job.url)
		assertEquals("the job is due the moment it is admitted, stamped by the injected clock", NOW, job.nextAttemptAt)
		assertEquals(NOW, job.createdAt)
		assertEquals(0, job.attempts)
		val parts = stagedParts(job, container)
		assertEquals("https://example.com/post", part(parts, "url")?.text)
		assertEquals("text/html", part(parts, "mediaType")?.text)
		assertEquals("Captured", part(parts, "title")?.text)
		assertEquals("manual", part(parts, "captureTrigger")?.text)
		val contentPart = part(parts, "content") ?: throw AssertionError("expected a content part")
		assertEquals("the content part needs a filename so the server treats it as a file", "content", contentPart.filename)
		assertEquals("<html><body>hi</body></html>", contentPart.text)
	}

	@Test
	fun `a shared link with browser-only characters saves and captures one normalized url`() = runTest {
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html())
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val shared = ShareExtractor.extract(
			SharedItems(
				listOf(
					SharedItem(
						contentText = null,
						urls = emptyList(),
						texts = listOf("Read https://example.com/path_(a^b)|c. Then stop"),
						pdfs = emptyList(),
					),
				),
			),
		)
		val normalized = "https://example.com/path_(a%5Eb)%7Cc"
		assertEquals("extraction settles on the one normalized article", normalized, shared?.url)

		val saver = makeSaver(store = store, captor = captor, container = container)
		val outcome = saver.run(url = shared?.url, fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals("the capture keys on the normalized url", listOf(normalized), captor.capturedUrls)
		assertEquals("the link is saved under the normalized url", normalized, postedUrl(urlOnlyPosts().single()))
		assertEquals(
			"the staged content form carries the same normalized url",
			normalized,
			part(stagedParts(queuedJobs(container).single(), container), "url")?.text,
		)
		assertUploadedNothing()
	}

	@Test
	fun `saves a scheme-less shared link as the normalised http url the extractor produced`() = runTest {
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(html = "<html><body>hi</body></html>"))
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val shared = ShareExtractor.extract(
			SharedItems(
				listOf(
					SharedItem(
						contentText = null,
						urls = emptyList(),
						texts = listOf("read example.com/post today"),
						pdfs = emptyList(),
					),
				),
			),
		)
		assertEquals("the extractor normalises a scheme-less link to an absolute http URL", "http://example.com/post", shared?.url)

		val saver = makeSaver(store = store, captor = captor, container = container)
		val outcome = saver.run(url = shared?.url, fallbackTitle = shared?.title, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(
			"the scheme-less link is captured as the normalised absolute URL",
			listOf("http://example.com/post"),
			captor.capturedUrls,
		)
		assertEquals("the link is saved with the normalised absolute URL", "http://example.com/post", postedUrl(urlOnlyPosts().single()))
		val job = queuedJobs(container).single()
		assertEquals("the upload is keyed on the normalised absolute URL", "http://example.com/post", job.url)
		assertEquals("http://example.com/post", part(stagedParts(job, container), "url")?.text)
		assertUploadedNothing()
	}

	@Test
	fun `readlists the job before it reports the link saved`() = runTest {
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(), renderTakes = 200.milliseconds)
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		var statesWhenReported: List<UploadJob.State> = emptyList()
		val saver = makeSaver(store = store, captor = captor, container = container)
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onSaved = { statesWhenReported = queuedJobs(container).map { it.state } },
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(
			"the job is on disk, and still owed a capture, at the moment the sheet is told the link is saved",
			listOf(UploadJob.State.CapturePending(detectedMediaType = null)),
			statesWhenReported,
		)
		assertUploadedNothing()
	}

	@Test
	fun `records the save for the app before it reports the link saved`() = runTest {
		// The app decides on return whether a deep-scrolled list is worth resetting
		// by this marker, so it must be on disk by the moment the sheet may close —
		// which is the moment the save is reported.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		var recordedWhenReported = false
		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onSaved = { recordedWhenReported = UnseenSave(container).exists },
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertTrue(
			"the marker is on disk at the moment the sheet is told the link is saved, so leaving right away still refreshes the app",
			recordedWhenReported,
		)
	}

	@Test
	fun `marks the job ready once the capture is staged`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		val job = queuedJobs(container).single()
		assertEquals("<html>hi</html>", part(stagedParts(job, container), "content")?.text)
		assertUploadedNothing()
	}

	@Test
	fun `reports the link saved before the content is staged`() = runTest {
		// The sheet is told "Saved" the moment the link lands, with the capture
		// still running behind it.
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(), renderTakes = 200.milliseconds)
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		var savePostsWhenReported = -1
		var readyWhenReported = true
		val saver = makeSaver(store = store, captor = captor, container = container)
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onSaved = {
				savePostsWhenReported = urlOnlyPosts().size
				readyWhenReported = queuedJobs(container).any { it.state == UploadJob.State.Ready(contentType = "text/html") }
			},
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals("the link is already on the server when the sheet is told 'Saved'", 1, savePostsWhenReported)
		assertFalse("the sheet does not wait for the capture before saying 'Saved'", readyWhenReported)
		val job = queuedJobs(container).single()
		assertEquals("<html>hi</html>", part(stagedParts(job, container), "content")?.text)
		assertUploadedNothing()
	}

	@Test
	fun `waits for a capture that outlasts the still-saving threshold`() = runTest {
		// The render ran past the point the sheet starts saying so. The journey
		// keeps waiting — the captor's own timeout is the only bound — so the
		// content is staged rather than abandoned.
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(html = "<html>slow</html>", title = "Slow"), renderTakes = 300.milliseconds)
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = captor, container = container, stillSavingAfter = 50.milliseconds)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		val job = queuedJobs(container).single()
		assertEquals("<html>slow</html>", part(stagedParts(job, container), "content")?.text)
		assertEquals("the link was saved exactly once, with no retry of any kind", 1, urlOnlyPosts().size)
		assertUploadedNothing()
	}

	@Test
	fun `signals still saving when the journey outlasts its threshold`() = runTest {
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(html = "<html>slow</html>", title = "Slow"), renderTakes = 300.milliseconds)
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		var stillSaving = 0
		val saver = makeSaver(store = store, captor = captor, container = container, stillSavingAfter = 50.milliseconds)
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onStillSaving = { stillSaving += 1 },
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals("the reader is told the sheet is still working, once", 1, stillSaving)
		assertUploadedNothing()
	}

	@Test
	fun `says nothing about still saving when the journey settles first`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		var stillSaving = 0
		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container, stillSavingAfter = 30.seconds)
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onStillSaving = { stillSaving += 1 },
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals("a save that settles inside the threshold never says it is running long", 0, stillSaving)
		assertUploadedNothing()
	}

	@Test
	fun `speaks the server's confirmation from the save response`() = runTest {
		// The 201 carries what to tell the reader; the journey hands it to the
		// sheet at the moment it paints, and the outcome carries the same words —
		// so the copy changes server-side, with no Play Store release.
		val store = loggedInStore()
		val emptyCaptor = FakeHtmlCaptor(page = CapturedPage.Empty)
		val savedBody = Fixtures.article(
			id = "url-saved",
			messagesJson = """
				{ "type": "success", "content": { "type": "text/html", "body": "Article saved" } },
				{ "type": "success", "content": { "type": "text/html", "body": "Saved to your reading list" } },
				{ "type": "success", "content": { "type": "application/pdf", "body": "%PDF-" } }
			""",
		)
		serveReadlistAndSave(extra = { record ->
			if (record.path == "/queue" && record.method == "POST") Stub.json(201, savedBody) else null
		})

		var reported: List<ServerMessage> = emptyList()
		val saver = makeSaver(store = store, captor = emptyCaptor, container = temporaryFolder.newFolder("files"))
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onSaved = { reported = it },
		)

		assertEquals(
			"the sheet is handed the renderable confirmation, and only the renderable",
			listOf("Article saved", "Saved to your reading list"),
			reported.map { it.plainText },
		)
		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(reported), outcome)
		assertUploadedNothing()
	}

	@Test
	fun `stages the shared pdf bytes without rendering or refetching`() = runTest {
		// The share sheet delivered the PDF itself (a PDF viewer, the Files app).
		// The journey must stage those bytes directly — no WebView render, no
		// refetch of an origin that might block a cookie-less second request.
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(html = "<html>never used</html>", title = "never used"))
		val container = temporaryFolder.newFolder("files")
		val pdfBytes = "%PDF-1.7\nshared pdf body".toByteArray(Charsets.UTF_8)
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = captor, container = container)
		val outcome = saver.run(url = "https://example.com/paper.pdf", fallbackTitle = "Paper", sharedPdf = { pdfBytes })

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals("delivered bytes must not trigger a WebView render", emptyList<String>(), captor.capturedUrls)
		assertTrue("delivered bytes must not be refetched from the origin", server.records("/paper.pdf").isEmpty())

		val job = queuedJobs(container).single()
		val parts = stagedParts(job, container)
		assertEquals("https://example.com/paper.pdf", part(parts, "url")?.text)
		assertEquals("application/pdf", part(parts, "mediaType")?.text)
		assertEquals("Paper", part(parts, "title")?.text)
		assertArrayEquals("the shared PDF bytes must reach the app unaltered", pdfBytes, part(parts, "content")?.body)
		assertUploadedNothing()
	}

	@Test
	fun `stages the shared pdf without a title part when the share carried a blank name`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		val pdfBytes = "%PDF-1.7\nunnamed".toByteArray(Charsets.UTF_8)
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.Empty), container = container)
		val outcome = saver.run(url = "https://example.com/paper.pdf", fallbackTitle = "", sharedPdf = { pdfBytes })

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		val parts = stagedParts(queuedJobs(container).single(), container)
		assertEquals("a blank title is no title", listOf("url", "mediaType", "captureTrigger", "content"), parts.map { it.name })
	}

	@Test
	fun `leaves the pdf the captor only detected for the app to fetch`() = runTest {
		// A shared URL the captor resolved to a PDF: the share target has no bytes
		// to stage, so it hands the app the media type and lets the app — which is
		// not running under the share sheet's memory budget — fetch them.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.PdfDetected), container = container)
		val outcome = saver.run(url = "https://example.com/paper.pdf", fallbackTitle = "Paper", sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(
			"the app is told what the captor learned, so it does not have to re-detect it",
			listOf(UploadJob.State.CapturePending(detectedMediaType = "application/pdf")),
			queuedJobs(container).map { it.state },
		)
		assertTrue("the share target must not spend its memory budget fetching the PDF", server.records("/paper.pdf").isEmpty())
		assertUploadedNothing()
	}

	@Test
	fun `ignores shared bytes without pdf magic`() = runTest {
		// Bytes the share sheet claimed were a PDF but that don't carry the `%PDF-`
		// magic header must not be staged; the journey falls back to the normal
		// capture path for the URL.
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(html = "<html><body>hi</body></html>"))
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = captor, container = container)
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = { "not a pdf at all".toByteArray(Charsets.UTF_8) },
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals("junk shared bytes must fall back to the capture path", listOf("https://example.com/post"), captor.capturedUrls)
		val job = queuedJobs(container).single()
		assertEquals("the junk bytes must never be staged as a PDF", "text/html", part(stagedParts(job, container), "mediaType")?.text)
		assertUploadedNothing()
	}

	@Test
	fun `falls back to the capture when the shared pdf loads as nothing`() = runTest {
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html())
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = captor, container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = { null })

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(listOf("https://example.com/post"), captor.capturedUrls)
		val job = queuedJobs(container).single()
		assertEquals("text/html", part(stagedParts(job, container), "mediaType")?.text)
	}

	@Test
	fun `uses the shared title when the rendered page has none`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html(title = null)), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = "Shared title", sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		val job = queuedJobs(container).single()
		assertEquals("Shared title", job.title)
		assertEquals("Shared title", part(stagedParts(job, container), "title")?.text)
	}

	@Test
	fun `stages no title when neither the page nor the share carries one`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html(title = "")), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		val job = queuedJobs(container).single()
		assertNull(job.title)
		assertEquals(listOf("url", "mediaType", "captureTrigger", "content"), stagedParts(job, container).map { it.name })
	}

	@Test
	fun `leaves the job pending when the capture is empty`() = runTest {
		// The capture produced no HTML, so there is nothing to stage — the job
		// stays as it was admitted, for the app to capture on device.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.Empty), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = "Shared title", sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(1, urlOnlyPosts().size)
		assertEquals(listOf(UploadJob.State.CapturePending(detectedMediaType = null)), queuedJobs(container).map { it.state })
		assertUploadedNothing()
	}

	@Test
	fun `uploads nothing when the shared page answered the device with an HTTP error`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(
			store = store,
			captor = FakeHtmlCaptor(
				page = CapturedPage.Html(html = "<html>captcha</html>", title = "Just a moment", mainFrameHttpError = 403),
			),
			container = container,
		)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = "Shared title", sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals("the link itself is still saved", 1, urlOnlyPosts().size)
		assertEquals(
			"an error page the origin answered with is never staged as the article",
			listOf(UploadJob.State.CapturePending(detectedMediaType = null)),
			queuedJobs(container).map { it.state },
		)
		assertUploadedNothing()
	}

	@Test
	fun `leaves the job pending when the rendered page is blank`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html(html = "")), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		val job = queuedJobs(container).single()
		assertEquals(UploadJob.State.CapturePending(detectedMediaType = null), job.state)
		assertFalse("a blank page stages no body", jobStore(container).bytesFile(job).exists())
	}

	@Test
	fun `readlists nothing when the server advertises no content action`() = runTest {
		// The server offers the URL-only save but no `save-content`. There is
		// nowhere to send the capture, so nothing is queued for the app.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		val saveArticleOnly = """
			{ "name": "save-article", "href": "/queue", "method": "POST", "type": "application/json", "fields": [{ "name": "url", "type": "url" }] }
		"""
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (record.method == "POST") {
						Stub.json(201, Fixtures.article(id = "url-saved"))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article(id = "a1")), actionsJson = saveArticleOnly))
					}
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.Saved(emptyList()), outcome)
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
		assertUploadedNothing()
	}

	@Test
	fun `readlists nothing without a shared store`() = runTest {
		// A build whose shared file store cannot be resolved still saves the link;
		// only the enrichment upload is lost.
		val store = loggedInStore()
		serveReadlistAndSave()

		val oauth = plainOAuth(store)
		val saver = SaveSharedPage(
			store = store,
			api = api(store, oauth = oauth),
			oauth = oauth,
			captor = FakeHtmlCaptor(page = html()),
			jobs = null,
			unseenSave = null,
			shareTarget = ShareTarget(InMemoryReaderChoiceStorage()),
			readlistChooser = ReadlistChooser { emptySet() },
			clock = Clock.fixed(NOW, ZoneOffset.UTC),
			translations = EnUsTranslations,
		)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.Saved(emptyList()), outcome)
		assertEquals(1, urlOnlyPosts().size)
		assertUploadedNothing()
	}

	@Test
	fun `still reports the link saved when the readlist cannot be written`() = runTest {
		// The link is on the server before the readlist is touched; a readlist that
		// cannot admit or stage costs the enrichment upload and nothing else.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		File(container, "upload-queue").writeText("a file where the readlist directory should be")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(1, urlOnlyPosts().size)
		assertTrue("the save itself landed, so the app still refreshes on return", UnseenSave(container).exists)
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
		assertUploadedNothing()
	}

	@Test
	fun `still reports the link saved when the detected pdf cannot be recorded`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		File(container, "upload-queue").writeText("a file where the readlist directory should be")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.PdfDetected), container = container)
		val outcome = saver.run(url = "https://example.com/paper.pdf", fallbackTitle = "Paper", sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(1, urlOnlyPosts().size)
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
	}

	@Test
	fun `refuses when the server refuses the save`() = runTest {
		// The server refuses the save with a message-only error (e.g. a locked
		// account). The journey must surface it as Refused so the shell shows the
		// server's message, and must readlist nothing for an article that never landed.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (record.method == "POST") {
						Stub.json(403, Fixtures.accountLockedError())
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article(id = "a1"))))
					}
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		val refused = outcome as? SaveSharedOutcome.Refused ?: throw AssertionError("expected Refused, got $outcome")
		assertEquals("text/html", refused.messages.single().content.type)
		assertTrue(
			"the refusal must carry the server's contact message verbatim",
			refused.messages.single().content.body.contains("readplace+verification@readplace.com"),
		)
		assertEquals("a refused save has no article to enrich", emptyList<UploadJob>(), queuedJobs(container))
		assertFalse(
			"a refused save must not make the app reset a deep-scrolled list for a link that never landed",
			UnseenSave(container).exists,
		)
		assertEquals(
			"a refusal is the server's answer, not a stale address: the save is not re-discovered and retried",
			1,
			urlOnlyPosts().size,
		)
		assertUploadedNothing()
	}

	@Test
	fun `re-discovers past the cache and retries once when the save action has moved`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		val cache = Cache(temporaryFolder.newFolder("cache"), 10L * 1024 * 1024)
		val entryGets = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/" -> cacheableCollection(saveArticleHref = if (entryGets.incrementAndGet() == 1) "/queue/save-v1" else "/queue/save-v2")
				"/queue/save-v1" -> Stub.json(410, "{}")
				"/queue/save-v2" -> Stub.json(201, Fixtures.article("url-saved"))
				else -> Stub.json(404, "{}")
			}
		}

		var saved = 0
		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.Empty), container = container, cache = cache)
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onSaved = { saved += 1 },
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(
			"the save is retried exactly once, against the action the fresh discovery advertised, with the same URL",
			listOf("/queue/save-v1", "/queue/save-v2"),
			server.records.filter { it.method == "POST" }.map { it.path },
		)
		assertEquals("https://example.com/post", postedUrl(server.records.last { it.method == "POST" }))
		val rediscovery = server.records.filter { it.method == "GET" }.last()
		assertEquals("the re-discovery starts from the entry point, the one URL the client knows", "/", rediscovery.path)
		assertEquals(
			"and bypasses the discovery cache, so the moved href is never re-read from the stale copy",
			CacheControl.FORCE_NETWORK.toString(),
			rediscovery.header("Cache-Control"),
		)
		assertEquals("the rediscovered page admits exactly one capture job", 1, queuedJobs(container).size)
		assertEquals("the sheet is told the link is saved exactly once", 1, saved)
		assertTrue("the retried save landed, so the app owes the list a refresh", UnseenSave(container).exists)
		assertUploadedNothing()
	}

	@Test
	fun `a save retry and its staged upload retain one observed decision`() = runTest {
		val container = temporaryFolder.newFolder("files")
		val lookup = """{"name":"lookup-article","href":"/lookup","method":"GET","fields":[{"name":"url","type":"url"},{"name":"preparePick","type":"text"}]}"""
		val content = """{"name":"save-content","href":"/upload","method":"POST"}"""
		val observed = """{"name":"save-article","href":"/save","method":"POST","fields":[{"name":"pickGesture","type":"hidden","value":"original-observation"}]}"""
		val saves = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(emptyList(), actionsJson = listOf(saveArticleActionJson("/save"), lookup, content).joinToString(",")))
				"/lookup" -> Stub.json(200, Fixtures.collection(emptyList(), actionsJson = observed))
				"/save" -> if (saves.incrementAndGet() == 1) Stub.json(410, "{}") else Stub.json(201, Fixtures.article("saved"))
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(loggedInStore(), FakeHtmlCaptor(page = html()), container)
		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), saver.run("https://example.com/post", null, null))
		assertEquals("1", server.records("/lookup").single().request.url.queryParameter("preparePick"))
		assertEquals(listOf("original-observation", "original-observation"), server.records("/save").map {
			Json.parseToJsonElement(String(it.body, Charsets.UTF_8)).jsonObject["pickGesture"]?.jsonPrimitive?.content
		})
		assertEquals("original-observation", queuedJobs(container).single().pickGesture)
	}

	@Test
	fun `retries the save only once`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, movableCollection(saveArticleHref = "/queue/save-v1"))
				"/queue/save-v1" -> Stub.json(410, "{}")
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.Empty), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.Failed("Server error 410."), outcome)
		assertEquals(
			"one re-discovery and one retry: a second failure surfaces instead of looping",
			2,
			server.records.count { it.method == "POST" },
		)
		assertEquals(
			"the collection was read twice — the discovery and the one re-discovery",
			2,
			server.records("/queue").count { it.method == "GET" },
		)
		assertFalse("nothing landed, so the app owes the list no reset", UnseenSave(container).exists)
	}

	@Test
	fun `does not re-discover after a forbidden save`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (record.method == "POST") {
						Stub.json(403, "{}")
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					}
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.Empty), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.Failed("Server error 403."), outcome)
		assertEquals("a 403 is the server's answer, not a stale address: no re-discovery, no retry", 1, urlOnlyPosts().size)
		assertEquals(1, server.records("/queue").count { it.method == "GET" })
	}

	@Test
	fun `a save offers the advertised destination without opening it or retrying on queued or refused`() = runTest {
		val messages = """"messages":[{"type":"warning","content":{"type":"text/html","body":"Allowance used"}}]"""
		for ((status, properties) in listOf(
			201 to """"id":"saved","url":"https://example.org/article",$messages""",
			409 to messages,
			429 to """"code":"daily_save_limit","message":"Allowance used" """,
		)) {
			serveReadlistAndSave { record ->
				when {
					record.path != "/queue" -> null
					record.method == "GET" -> Stub.json(200, Fixtures.collection(emptyList(),
						actionsJson = Fixtures.COLLECTION_ACTIONS + """,{"name":"create-session","href":"/mint-here","method":"POST"}"""))
					else -> Stub.json(status, """
						{"properties":{$properties},"links":[null,{"rel":["related","account"],"title":"Account","href":"/next?platform=android"}]}
					""")
				}
			}
			val saver = makeSaver(loggedInStore(), FakeHtmlCaptor(page = CapturedPage.Empty), temporaryFolder.newFolder("files-$status"))
			val links = mutableListOf<ShareRelatedLink>()
			val outcome = saver.run(url = "https://example.org/article", fallbackTitle = null, sharedPdf = null,
				onRelated = { links += it })
			val link = links.single()
			assertEquals("Account", link.title)
			assertEquals(server.baseUrl + "/next?platform=android&shell=app", link.url)
			assertEquals("/mint-here", link.session?.href)
			assertTrue(server.records("/mint-here").isEmpty())
			val statusText = ShareStatusPresentation.of(outcome, EnUsTranslations)
			assertEquals("Allowance used", statusText.subtitle ?: statusText.message)
			if (status == 429) assertEquals(SaveSharedOutcome.DailySaveLimitReached("Allowance used"), outcome)
		}
	}

	@Test
	fun `only a titled related link on the configured server can open an authenticated sheet`() {
		val base = "https://readplace.com"
		val valid = SirenLink(listOf("related"), "/next", "Account")
		val ignored = listOf(
			SirenLink(listOf("read"), "/other", "Article"),
			valid.copy(title = " "),
			valid.copy(href = "//example.org"),
			valid.copy(href = "https://example.org"),
			valid.copy(href = "https://user@readplace.com"),
			valid.copy(href = "https://readplace.com:4500"),
			valid.copy(href = "http://readplace.com"),
			valid.copy(href = "javascript:alert(1)"),
		)
		assertNull(ShareRelatedLink.first(ignored, base, null))
		assertNull(ShareRelatedLink.first(listOf(valid), "not a server", null))
		val foreign = SirenAction("create-session", "https://example.org", "POST", null, null, null)
		assertNull(ShareRelatedLink.first(listOf(valid), base, foreign))
		assertEquals("Account", ShareRelatedLink.first(ignored + valid, base, null)?.title)
	}

	@Test
	fun `says the daily save limit is reached without re-discovering or posting again`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (record.method == "POST") {
						Stub.json(
								429,
								"""{ "class": ["error"], "properties": { "code": "daily_save_limit", "message": "You've reached today's limit for new saves. Links you already saved still open." } }""",
							)
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					}
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.Empty), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.DailySaveLimitReached("You've reached today's limit for new saves. Links you already saved still open."), outcome)
		assertEquals("the daily limit is the server's answer, not a stale address: no re-discovery, no second post", 1, urlOnlyPosts().size)
		assertEquals(1, server.records("/queue").count { it.method == "GET" })
	}

	@Test
	fun `does not re-discover after a non-403 refusal`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (record.method == "POST") {
						Stub.json(422, Fixtures.messageRefusal(mediaType = "text/markdown", body = "**refused**"))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					}
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.Empty), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(
			"the message is dropped for its media type, but the refusal still stands rather than degrading to a generic failure",
			SaveSharedOutcome.Refused(emptyList()),
			outcome,
		)
		assertEquals("a refusal is never re-discovered and retried", 1, urlOnlyPosts().size)
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
		assertFalse("no link landed, so the app owes the list no reset", UnseenSave(container).exists)
	}

	@Test
	fun `saves without admission when the re-discovered page dropped save-content`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		val queueGets = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (queueGets.incrementAndGet() == 1) {
						Stub.json(200, movableCollection(saveArticleHref = "/queue/save-v1", withSaveContent = true))
					} else {
						Stub.json(200, movableCollection(saveArticleHref = "/queue/save-v2", withSaveContent = false))
					}
				"/queue/save-v1" -> Stub.json(410, "{}")
				"/queue/save-v2" -> Stub.json(201, Fixtures.article("url-saved"))
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.Saved(emptyList()), outcome)
		assertEquals(listOf("/queue/save-v1", "/queue/save-v2"), server.records.filter { it.method == "POST" }.map { it.path })
		assertEquals("the obsolete page offered no home for a capture, so nothing is queued", emptyList<UploadJob>(), queuedJobs(container))
		assertTrue("the retried save landed", UnseenSave(container).exists)
		assertUploadedNothing()
	}

	@Test
	fun `gives up when the re-discovered collection offers no save action`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		val queueGets = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (queueGets.incrementAndGet() == 1) {
						Stub.json(200, movableCollection(saveArticleHref = "/queue/save-v1"))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), actionsJson = ""))
					}
				"/queue/save-v1" -> Stub.json(404, "{}")
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = CapturedPage.Empty), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.NoSaveAction, outcome)
		assertEquals(
			"only the first, stale-href save was attempted",
			listOf("/queue/save-v1"),
			server.records.filter { it.method == "POST" }.map { it.path },
		)
		assertFalse(UnseenSave(container).exists)
	}

	@Test
	fun `a cancellation while an eligible save failure is in flight adds no re-discovery`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		val gate = RecordingServer.Gate()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (record.method == "POST") {
						gate.holding(Stub.json(410, "{}"))
					} else {
						Stub.json(200, movableCollection(saveArticleHref = "/queue"))
					}
				else -> Stub.json(404, "{}")
			}
		}

		var outcome: SaveSharedOutcome? = null
		val saver = makeSaver(
			store = store,
			captor = FakeHtmlCaptor(page = CapturedPage.Empty),
			container = container,
			ioDispatcher = Dispatchers.IO,
		)
		val journey = launch {
			outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)
		}
		awaitArrival(gate)
		journey.cancel()
		gate.release()
		journey.join()

		assertTrue(journey.isCancelled)
		assertNull("a cancelled journey paints nothing", outcome)
		assertEquals("no replacement save is discovered after the cancellation", 1, urlOnlyPosts().size)
		assertEquals("the cancellation adds no re-discovery of the collection", 1, server.records("/queue").count { it.method == "GET" })
	}

	@Test
	fun `a signed-out share records its start and its sign-in prompt as the share surface`() = runTest {
		val credentials = recordedCredentials(signedIn = false)
		val saver = makeSaver(
			store = credentials.store,
			oauth = credentials.oauth,
			captor = FakeHtmlCaptor(page = html()),
			container = temporaryFolder.newFolder("files"),
		)

		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.NotLoggedIn, outcome)
		assertEquals(
			listOf(
				listOf(AuthEvent.CONTEXT_STARTED, AuthSurface.SHARE, null, null),
				listOf(AuthEvent.LOGIN_PROMPT_SHOWN, AuthSurface.SHARE, AuthReason.NO_CREDENTIALS, null),
			),
			journal(credentials.records),
		)
	}

	@Test
	fun `a signed-in share records only its start as the share surface`() = runTest {
		val credentials = recordedCredentials(signedIn = true)
		serveReadlistAndSave()
		val saver = makeSaver(
			store = credentials.store,
			oauth = credentials.oauth,
			captor = FakeHtmlCaptor(page = html(html = "<html><body>hi</body></html>")),
			container = temporaryFolder.newFolder("files"),
		)

		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(listOf(listOf(AuthEvent.CONTEXT_STARTED, AuthSurface.SHARE, null, null)), journal(credentials.records))
	}

	@Test
	fun `guards when logged out`() = runTest {
		// A logged-out store must short-circuit before any network call or PDF
		// byte load.
		val loggedOut = TokenStore(InMemoryTokenStorage())
		val container = temporaryFolder.newFolder("files")
		val captor = FakeHtmlCaptor(page = html(html = "<html></html>", title = "x"))
		val saver = makeSaver(store = loggedOut, captor = captor, container = container)

		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = {
				fail("PDF bytes must not be loaded when logged out")
				null
			},
		)

		assertEquals(SaveSharedOutcome.NotLoggedIn, outcome)
		assertEquals(emptyList<String>(), captor.capturedUrls)
		assertTrue("no network must be attempted when logged out", server.records.isEmpty())
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
		assertUploadedNothing()
	}

	@Test
	fun `a rejected refresh grant signs the share target out so the next share asks to sign in`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		server.handle { record ->
			when (record.path) {
				"/oauth/token" -> Stub.json(400, """{"error":"invalid_grant"}""")
				else -> Stub.json(401, "{}")
			}
		}
		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)

		val first = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)
		val second = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.Failed("Your session expired. Please sign in again."), first)
		assertEquals(SaveSharedOutcome.NotLoggedIn, second)
		assertEquals("the rejected refresh token is never sent again", 1, server.records("/oauth/token").size)
	}

	@Test
	fun `a throttled refresh keeps the share target signed in and says to try again`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		server.handle { record ->
			when (record.path) {
				"/oauth/token" -> Stub(429, mapOf("Content-Type" to "text/plain", "Retry-After" to "60"), "slow down".toByteArray())
				else -> Stub.json(401, "{}")
			}
		}
		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)

		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.Failed("Could not refresh the session. Please try again."), outcome)
		assertEquals(OAuthTokens(AccessToken("access-1"), RefreshToken("refresh-1")), store.tokens)
	}

	@Test
	fun `names the store's failure when the tokens cannot be read`() = runTest {
		// An unreadable store is not a signed-out account: the shell must name the
		// failure rather than tell a signed-in user to sign in.
		val unreadable = TokenStore(
			InMemoryTokenStorage(unreadable = mapOf(TokenKey.ACCESS_TOKEN to AEADBadTagException("keystore key no longer decrypts"))),
		)
		val container = temporaryFolder.newFolder("files")
		val captor = FakeHtmlCaptor(page = html())
		val saver = makeSaver(store = unreadable, captor = captor, container = container)

		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = {
				fail("PDF bytes must not be loaded when the store cannot be read")
				null
			},
		)

		assertEquals(SaveSharedOutcome.StorageUnavailable("AEADBadTagException"), outcome)
		assertEquals(emptyList<String>(), captor.capturedUrls)
		assertTrue("no network must be attempted when the store cannot be read", server.records.isEmpty())
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
	}

	@Test
	fun `asks for the web link when only pdf bytes are shared`() = runTest {
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(html = "<html></html>", title = "x"))
		val container = temporaryFolder.newFolder("files")
		val saver = makeSaver(store = store, captor = captor, container = container)

		val outcome = saver.run(
			url = null,
			fallbackTitle = "Form.pdf",
			sharedPdf = {
				fail("PDF bytes must not be loaded when there is no article URL")
				null
			},
		)

		assertEquals(SaveSharedOutcome.PdfNeedsLink, outcome)
		assertEquals(emptyList<String>(), captor.capturedUrls)
		assertTrue("no network must be attempted without an article URL", server.records.isEmpty())
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
		assertUploadedNothing()
	}

	@Test
	fun `returns no link when nothing with a link is shared`() = runTest {
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		val captor = FakeHtmlCaptor(page = html(html = "<html></html>", title = "x"))
		val saver = makeSaver(store = store, captor = captor, container = container)

		val outcome = saver.run(url = null, fallbackTitle = "Notes", sharedPdf = null)

		assertEquals(SaveSharedOutcome.NoLink, outcome)
		assertTrue("no network must be attempted without an article URL", server.records.isEmpty())
	}

	@Test
	fun `returns no save action when the server offers no url-only save`() = runTest {
		// The readlist loaded but advertised no `save-article`, so there is no link to
		// save and nothing to enrich.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		val searchOnly = """{ "name": "search", "href": "/queue", "method": "GET" }"""
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article(id = "a1")), actionsJson = searchOnly))
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.NoSaveAction, outcome)
		assertTrue(
			"no save must be attempted when the server offers no save action",
			server.records.none { it.method == "POST" },
		)
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
		assertUploadedNothing()
	}

	@Test
	fun `fails when the readlist response is undecodable`() = runTest {
		// The readlist replied 200 with the negotiated Siren media type but a body
		// that is not a Siren collection (a JSON array), so the journey surfaces
		// the API's own decode message as Failed — and attempts no save.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, "[]")
				else -> Stub.json(404, "{}")
			}
		}

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)

		assertEquals(SaveSharedOutcome.Failed("Could not read the server response."), outcome)
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
		assertUploadedNothing()
	}

	@Test
	fun `fails with a generic message when the failure describes nothing`() = runTest {
		// A failure the client cannot read a message out of still has to say
		// something the user can act on, rather than showing an empty card.
		val store = loggedInStore()
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = container)
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onNotice = { throw IllegalStateException() },
		)

		assertEquals(SaveSharedOutcome.Failed("Save failed."), outcome)
		assertEquals("the failure struck before the save, so no link landed", 0, urlOnlyPosts().size)
		assertEquals(emptyList<UploadJob>(), queuedJobs(container))
		assertUploadedNothing()
	}

	@Test
	fun `a cancelled journey reports no outcome`() = runTest {
		// The share target going away mid-render cancels the journey; cancellation
		// propagates rather than being painted as a failed save.
		val store = loggedInStore()
		val captor = FakeHtmlCaptor(page = html(), renderTakes = 10.minutes)
		val container = temporaryFolder.newFolder("files")
		serveReadlistAndSave()

		var outcome: SaveSharedOutcome? = null
		val saver = makeSaver(store = store, captor = captor, container = container)
		val journey = launch {
			outcome = saver.run(url = "https://example.com/post", fallbackTitle = null, sharedPdf = null)
		}
		runCurrent()
		journey.cancel()
		journey.join()

		assertTrue(journey.isCancelled)
		assertNull("a cancelled journey paints nothing", outcome)
		assertEquals("the link had already landed when the render was cut short", 1, urlOnlyPosts().size)
		assertEquals(
			listOf(UploadJob.State.CapturePending(detectedMediaType = null)),
			queuedJobs(container).map { it.state },
		)
	}

	@Test
	fun `surfaces the server save notice as soon as the list loads`() = runTest {
		// The readlist collection carries the server's save notice. The journey must
		// hand it to the shell as soon as the list loads — before the save lands —
		// so the caption is on screen for the whole phase it describes.
		val store = loggedInStore()
		val notice = """{ "type": "warning", "content": { "type": "text/html", "body": "Don't close this — it's still saving." } }"""
		serveReadlistAndSave(messagesJson = notice)

		var noticed: List<ServerMessage> = emptyList()
		var savePostsWhenNoticed = -1
		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = temporaryFolder.newFolder("files"))
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onNotice = { messages ->
				noticed = messages
				savePostsWhenNoticed = urlOnlyPosts().size
			},
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals(
			"the server's save notice reaches the shell verbatim",
			listOf("Don't close this — it's still saving."),
			noticed.map { it.plainText },
		)
		assertEquals("the notice is up before the save it describes", 0, savePostsWhenNoticed)
		assertUploadedNothing()
	}

	@Test
	fun `fires the notice callback empty when the server offers none`() = runTest {
		// A server that emits no collection notice still drives the callback once — with
		// no messages — so the shell can leave the caption hidden rather than assume it.
		val store = loggedInStore()
		serveReadlistAndSave()

		var callbackCount = 0
		var lastMessages: List<ServerMessage> = listOf(ServerMessage("warning", ServerMessage.Content("text/html", "stale")))
		val saver = makeSaver(store = store, captor = FakeHtmlCaptor(page = html()), container = temporaryFolder.newFolder("files"))
		val outcome = saver.run(
			url = "https://example.com/post",
			fallbackTitle = null,
			sharedPdf = null,
			onNotice = { messages ->
				callbackCount += 1
				lastMessages = messages
			},
		)

		assertEquals(SaveSharedOutcome.SavedAwaitingUpload(emptyList()), outcome)
		assertEquals("the callback fires exactly once per save", 1, callbackCount)
		assertTrue("with no server notice, the callback carries no messages", lastMessages.isEmpty())
		assertUploadedNothing()
	}

	@Test
	fun `the first racer takes the claim`() {
		assertTrue(FirstClaim().take())
	}

	@Test
	fun `every racer after the first is refused`() {
		val claim = FirstClaim()

		assertTrue(claim.take())
		assertFalse("a second resume of the same continuation would trap", claim.take())
		assertFalse(claim.take())
	}

	private object Fixtures {
		fun article(id: String, url: String = "https://example.com/post", messagesJson: String? = null): String {
			// Emitted only when set, so a fixture without it models a server that
			// sends no confirmation messages.
			val messages = if (messagesJson != null) ", \"messages\": [$messagesJson]" else ""
			return """
				{
					"class": ["article"],
					"rel": ["item"],
					"properties": {
						"id": "$id",
						"url": "$url",
						"title": "A Title",
						"status": "unread",
						"savedAt": "2026-05-30T10:00:00.000Z"$messages
					},
					"links": [{ "rel": ["read"], "href": "/queue/$id/view" }]
				}
			"""
		}

		/** The collection-level actions a healthy `/queue` advertises (URL-only save,
		 * content save, search). */
		const val COLLECTION_ACTIONS = """
			{ "name": "save-article", "href": "/queue", "method": "POST", "type": "application/json", "fields": [{ "name": "url", "type": "url" }, { "name": "readlists", "type": "text", "maxItems": 7 }] },
			{ "name": "save-content", "href": "/queue/save-content", "method": "POST", "type": "multipart/form-data", "fields": [{ "name": "url", "type": "url" }, { "name": "content", "type": "file" }, { "name": "mediaType", "type": "text" }, { "name": "title", "type": "text" }] },
			{ "name": "search", "href": "/queue", "method": "GET", "fields": [{ "name": "status", "type": "text" }] }
		"""

		/** Two extra readlists beside mainline (`All`, which sits at the `/queue`
		 * root), so a first share has somewhere other than mainline to offer and the
		 * chooser is invoked. */
		const val READLISTS = """
			{ "label": "All", "rel": "current", "href": "/queue" },
			{ "label": "Work", "rel": "readlist", "href": "/queue?queue=work" },
			{ "label": "Later", "rel": "readlist", "href": "/queue?queue=later" }
		"""

		fun collection(
			entitiesJson: List<String>,
			actionsJson: String = COLLECTION_ACTIONS,
			messagesJson: String? = null,
			readlistsJson: String? = null,
		): String {
			// Injected into `properties` only when set, so a caller that doesn't opt in
			// models a server that emits no collection-level notice.
			val messages = if (messagesJson != null) ", \"messages\": [$messagesJson]" else ""
			val readlists = if (readlistsJson != null) ", \"readlists\": [$readlistsJson]" else ""
			return """
				{
					"class": ["collection", "articles"],
					"properties": { "total": 1, "page": 1, "pageSize": 20$messages$readlists },
					"entities": [${entitiesJson.joinToString(",\n")}],
					"links": [
						{ "rel": ["self"], "href": "/queue?page=1" },
						{ "rel": ["root"], "href": "/queue" }
					],
					"actions": [$actionsJson]
				}
			"""
		}

		/** The refusal the server returns on a write it won't allow (a locked
		 * account): server-authored messages for the client to render, and
		 * deliberately no code and no action. Single-quoted HTML keeps the fixture
		 * valid JSON. */
		fun accountLockedError(): String =
			"""{ "class": ["error"], "properties": { "messages": [{ "type": "warning", "content": { "type": "text/html", "body": "Your account is locked because your email was never verified. Email <a href='mailto:readplace+verification@readplace.com'>readplace+verification@readplace.com</a> to restore access." } }] } }"""

		fun messageRefusal(mediaType: String, body: String, type: String = "warning"): String =
			"""{ "class": ["error"], "properties": { "messages": [{ "type": "$type", "content": { "type": "$mediaType", "body": "$body" } }] } }"""
	}

	private companion object {
		const val USER_AGENT = "Readplace/1 Android/16"
		val NOW: Instant = Instant.parse("2026-05-30T10:00:00Z")
	}
}

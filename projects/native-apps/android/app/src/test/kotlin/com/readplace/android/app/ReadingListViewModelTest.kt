package com.readplace.android.app

import com.readplace.android.RecordingServer
import com.readplace.android.RecordingServer.Gate
import com.readplace.android.RecordingServer.Record
import com.readplace.android.RecordingServer.Stub
import com.readplace.android.core.AccessToken
import com.readplace.android.core.ApiError
import com.readplace.android.core.AppConfig
import com.readplace.android.core.Article
import com.readplace.android.core.ContentState
import com.readplace.android.core.CrawlEstimate
import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.EphemeralCookieJar
import com.readplace.android.core.InMemoryReaderChoiceStorage
import com.readplace.android.core.LastViewedReadlist
import com.readplace.android.core.OAuth
import com.readplace.android.core.OAuthTokens
import com.readplace.android.core.OfflineCopy
import com.readplace.android.core.OfflineDownloadManifest
import com.readplace.android.core.OfflineDownloadRun
import com.readplace.android.core.OfflineReaderCopy
import com.readplace.android.core.OfflineReaderPages
import com.readplace.android.core.OfflineReadlistSnapshot
import com.readplace.android.core.ReaderPageResponse
import com.readplace.android.core.ReadlistDestination
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.RefreshToken
import com.readplace.android.core.ServerEndpoints
import com.readplace.android.core.SavedListHolder
import com.readplace.android.core.SavedListRecorder
import com.readplace.android.core.ServerMessage
import com.readplace.android.core.ShareTarget
import com.readplace.android.core.SharedArticlesDrop
import com.readplace.android.core.SirenAction
import com.readplace.android.core.SortChoice
import com.readplace.android.core.SirenLink
import com.readplace.android.core.TokenKey
import com.readplace.android.core.TokenStorage
import com.readplace.android.core.TokenStore
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.UnseenSave
import com.readplace.android.core.media.MediaUploadFailure
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadRecord
import com.readplace.android.core.media.MediaUploadStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.net.URLDecoder
import java.net.UnknownHostException
import java.io.File
import java.time.Duration
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class ReadingListViewModelTest {
	@get:Rule
	val server = RecordingServer()

	@get:Rule
	val folder = TemporaryFolder()

	private class RecordingTokenStorage : TokenStorage {
		val stored = mutableMapOf<TokenKey, String>()

		override fun readValue(key: TokenKey): Result<String?> = Result.success(stored[key])

		override fun setValue(key: TokenKey, value: String) {
			stored[key] = value
		}

		override fun removeValue(key: TokenKey) {
			stored.remove(key)
		}
	}

	private class EphemeralFlags : KeyValueFlags {
		val values = mutableMapOf<String, Boolean>()

		override fun getBoolean(key: String): Boolean? = values[key]

		override fun putBoolean(key: String, value: Boolean) {
			values[key] = value
		}
	}

	private fun loggedInStore(): TokenStore {
		val store = TokenStore(RecordingTokenStorage())
		store.save(OAuthTokens(AccessToken("access-1"), RefreshToken("refresh-1")))
		return store
	}

	private class OfflineSwitch {
		var down = false
		val refused = mutableListOf<String>()
	}

	private fun TestScope.api(store: TokenStore, ioDispatcher: CoroutineDispatcher, network: OfflineSwitch): ReadplaceApi {
		val client = OkHttpClient.Builder().cookieJar(EphemeralCookieJar()).followRedirects(false)
			.addInterceptor { chain ->
				val url = chain.request().url
				if (network.down) {
					network.refused += url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: "")
					throw UnknownHostException("offline")
				}
				chain.proceed(chain.request())
			}
			.build()
		val oauth = OAuth(endpoints = ServerEndpoints(server.baseUrl), store = store, http = OkHttpClient(), nativeUserAgent = "Readplace/1 Android/16")
		return ReadplaceApi(server.baseUrl, client, oauth, "Readplace/1 Android/16", { "en-US" }, ioDispatcher)
	}

	/** A heal or a drain no test asked for is a wrong turn, not a silent no-op:
	 * `Error` is outside the view model's `Exception` catch, so it fails the test.
	 *
	 * Most tests run the API's blocking HTTP on the test scheduler
	 * ([StandardTestDispatcher]), so the whole flow is deterministic under virtual
	 * time. A held-response race test passes `ioDispatcher = Dispatchers.IO` instead,
	 * so a request parked at a [Gate] blocks a real IO thread while the test scheduler
	 * stays free to drive the overlapping operation; the view model's own coroutines
	 * still run confined on the test scheduler. */
	private fun TestScope.viewModel(
		store: TokenStore = loggedInStore(),
		unseenSave: UnseenSave = UnseenSave(folder.newFolder()),
		lastViewed: LastViewedReadlist = LastViewedReadlist(InMemoryReaderChoiceStorage()),
		shareTarget: ShareTarget = ShareTarget(InMemoryReaderChoiceStorage()),
		healBlockedArticle: suspend (String) -> HealBlockedOutcome = { throw AssertionError("no heal expected for $it") },
		healArticleAutomatically: suspend (String) -> HealBlockedOutcome = {
			throw AssertionError("no automatic heal expected for $it")
		},
		automaticCaptureAttempts: AutomaticCaptureAttempts = AutomaticCaptureAttempts(EphemeralFlags()),
		reportAutomaticCaptureFailure: (String) -> Unit = {},
		drainUploadJobs: suspend () -> Unit = { throw AssertionError("no drain expected") },
		uploads: MediaUploadStore = MediaUploadStore(folder.newFolder()),
		retryUpload: (MediaUploadId) -> Unit = { throw AssertionError("no retry expected") },
		downloadUnreadOffline: suspend (OfflineDownloadRequest, (OfflineDownloadProgress) -> Unit) -> OfflineDownloadOutcome = { _, _ ->
			throw AssertionError("no offline download expected")
		},
		onSessionExpired: () -> Unit = {},
		now: () -> Instant = { Instant.EPOCH },
		reportProcessingRefreshFailure: (String) -> Unit = {},
		ioDispatcher: CoroutineDispatcher = StandardTestDispatcher(testScheduler),
		manifest: OfflineDownloadManifest = OfflineDownloadManifest(folder.newFolder(), ioDispatcher),
		network: OfflineSwitch = OfflineSwitch(),
		snapshot: OfflineReadlistSnapshot = OfflineReadlistSnapshot(folder.newFolder(), StandardTestDispatcher(testScheduler), now = { Instant.EPOCH }, diagnostics = {}),
		readerCopy: OfflineReaderCopy = OfflineReaderCopy(folder.newFolder(), StandardTestDispatcher(testScheduler), now = { Instant.EPOCH }),
		readerPages: OfflineReaderPages = pagesOn(folder.newFolder()),
		recorder: SavedListRecorder = SavedListHolder(null).recorder(),
	): ReadingListViewModel =
		ReadingListViewModel(
			api = api(store, ioDispatcher, network),
			snapshot = snapshot,
			unseenSave = unseenSave,
			lastViewed = lastViewed,
			shareTarget = shareTarget,
			healBlockedArticle = healBlockedArticle,
			healArticleAutomatically = healArticleAutomatically,
			automaticCaptureAttempts = automaticCaptureAttempts,
			reportAutomaticCaptureFailure = reportAutomaticCaptureFailure,
			drainUploadJobs = drainUploadJobs,
			uploads = uploads,
			retryUpload = retryUpload,
			downloadUnreadOffline = downloadUnreadOffline,
			manifest = manifest,
			onSessionExpired = onSessionExpired,
			now = now,
			reportProcessingRefreshFailure = reportProcessingRefreshFailure,
			readerCopy = readerCopy,
			readerPages = readerPages,
			translations = EnUsTranslations,
			recorder = recorder,
			scope = backgroundScope,
		)

	/** Waits — off the test scheduler, so the launched operation can run — until the
	 * request parked at [gate] has reached the server. */
	private suspend fun awaitArrival(gate: Gate) = withContext(Dispatchers.IO) { gate.awaitArrival() }

	private val ReadingListViewModel.articleIds: List<String> get() = state.value.articles.map { it.id }

	private val ReadingListViewModel.toolbarTokens: List<String> get() = state.value.collectionAffordances.map { it.token }

	private val ReadingListViewModel.tabLabels: List<String> get() = state.value.tabs.map { it.label }

	private val ReadingListViewModel.selectedTabHref: String? get() = state.value.selectedTabHref

	private val Record.page: String? get() = request.url.queryParameter("page")

	private fun firstPageReads(): Int = server.records("/queue").count { it.request.url.query == null }

	private fun formFields(body: ByteArray): Map<String, String> =
		String(body, Charsets.UTF_8).split("&")
			.filter { it.isNotEmpty() }
			.associate { pair ->
				val (name, value) = pair.split("=", limit = 2)
				URLDecoder.decode(name, "UTF-8") to URLDecoder.decode(value, "UTF-8")
			}

	/** The action the server advertised on a row, looked up by iterating its
	 * affordances — the same path the view does — so the test invokes the action
	 * the loop would render rather than a hand-built one. */
	private fun advertisedAction(article: Article, token: String): SirenAction =
		checkNotNull(article.affordances.first { it.token == token }.action)

	private fun article(
		readHref: String?,
		id: String = "a1",
		contentVersion: String? = null,
		contentState: ContentState? = ContentState.Available,
	): Article =
		Article(
			id = id, url = "https://example.com/x", title = "X", siteName = null, excerpt = null,
			imageUrl = null, readTimeLabel = null, isRead = false, savedAt = null,
			actions = emptyList(), links = emptyList(), readHref = readHref, processing = null, notice = null,
			contentVersion = contentVersion, contentState = contentState,
		)

	private fun keptReaderUrl(id: String): String = "${server.baseUrl}/queue/$id/view?platform=android"

	private val purgeAction = SirenAction(
		name = "purge-all", href = "/queue/purge", method = "POST", title = "Purge", type = null, fields = null,
	)

	/** A locked account: the readlist loads, but invoking a collection action is refused
	 * with a server-authored message. */
	private fun lockedAccountHandler(): (Record) -> Stub = { record ->
		when (record.path) {
			"/" -> Stub.redirect(to = "/queue")
			"/queue/purge" -> Stub.json(403, Fixtures.accountLockedError())
			"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
			else -> Stub.json(404, "{}")
		}
	}

	/** A two-item readlist whose `/queue/{id}/status` POST behaves per `statusStub`.
	 * The first collection GET serves the two rows; when `laterReadlist` is given,
	 * every subsequent collection GET serves it instead — the post-action truth a
	 * followed redirect (or a convergence load) returns. */
	private fun markReadHandler(laterReadlist: String? = null, statusStub: (String) -> Stub): (Record) -> Stub {
		val readlistGets = AtomicInteger()
		return { record ->
			when {
				record.path.endsWith("/status") -> statusStub(record.path)
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && readlistGets.incrementAndGet() > 1 && laterReadlist != null -> Stub.json(200, laterReadlist)
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), total = 2))
				else -> Stub.json(404, "{}")
			}
		}
	}

	/** A two-page readlist; `firstPage` answers every first-page read. */
	private fun twoPageHandler(firstPage: (Record) -> Stub): (Record) -> Stub = { record ->
		when {
			record.path == "/" -> Stub.redirect(to = "/queue")
			record.path == "/queue" && record.page == "2" ->
				Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2))
			record.path == "/queue" -> firstPage(record)
			else -> Stub.json(404, "{}")
		}
	}

	private fun twoPageHandler(): (Record) -> Stub =
		twoPageHandler {
			Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
		}

	/** A three-page readlist. */
	private fun threePageHandler(): (Record) -> Stub = { record ->
		when {
			record.path == "/" -> Stub.redirect(to = "/queue")
			record.path == "/queue" && record.page == "3" ->
				Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a5"), Fixtures.article("a6")), page = 3))
			record.path == "/queue" && record.page == "2" ->
				Stub.json(
					200,
					Fixtures.collection(
						listOf(Fixtures.article("a3"), Fixtures.article("a4")),
						extraLinks = """, { "rel": ["next"], "href": "/queue?page=3" }""",
						page = 2,
					),
				)
			record.path == "/queue" ->
				Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
			else -> Stub.json(404, "{}")
		}
	}

	/** A two-page readlist behind a flippable "account deleted" switch: once flipped,
	 * the server behaves as `POST /account/delete` leaves it — every authenticated
	 * call 401s and the token refresh is rejected (all sessions destroyed, all
	 * OAuth tokens revoked). */
	private fun deletableAccountHandler(accountDeleted: AtomicBoolean): (Record) -> Stub {
		val live = twoPageHandler()
		return { record ->
			when {
				accountDeleted.get() -> if (record.path == "/oauth/token") Stub.json(400, """{"error":"invalid_grant"}""") else Stub.json(401, "{}")
				else -> live(record)
			}
		}
	}

	/** A one-item readlist; from the second collection GET on, `laterReadlist` (when
	 * given) is served instead — the truth a landed heal reconciles with. */
	private fun blockedCaptureHandler(laterReadlist: String? = null): (Record) -> Stub {
		val readlistGets = AtomicInteger()
		return { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && readlistGets.incrementAndGet() > 1 && laterReadlist != null -> Stub.json(200, laterReadlist)
				record.path == "/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
	}

	private fun TestScope.pagesOn(directory: File): OfflineReaderPages =
		OfflineReaderPages(directory, StandardTestDispatcher(testScheduler), now = { Instant.EPOCH }, currentGeneration = { 0 })

	private suspend fun OfflineReaderPages.keepPage(readerUrl: String, articleId: String, contentVersion: String) {
		val response = ReaderPageResponse(contentType = "text/html", contentSecurityPolicy = null, contentVersion = null, body = "<p>Body</p>".toByteArray())
		keep(readerUrl = readerUrl, articleId = articleId, contentVersion = contentVersion, response = response, generation = 0)
	}

	@Test
	fun `a row is available offline only when the page kept for its own reader link is current and the row is ready`() = runTest {
		val directory = folder.newFolder()
		pagesOn(directory).keepPage(readerUrl = keptReaderUrl("a1"), articleId = "a1", contentVersion = "v1")
		val viewModel = viewModel(readerPages = pagesOn(directory))
		runCurrent()
		val state = viewModel.state.value

		assertEquals(
			listOf(true, true, false, false, false, false, false, false),
			listOf(
				state.isAvailableOffline(article(readHref = "/queue/a1/view", contentVersion = "v1"), now = Instant.EPOCH),
				state.isAvailableOffline(article(readHref = "/queue/a1/view", contentVersion = "v1"), now = Instant.EPOCH + OfflineCopy.MAXIMUM_AGE),
				state.isAvailableOffline(
					article(readHref = "/queue/a1/view", contentVersion = "v1"),
					now = Instant.EPOCH + OfflineCopy.MAXIMUM_AGE + Duration.ofSeconds(1),
				),
				state.isAvailableOffline(article(readHref = "/queue/a1/view", contentVersion = "v2"), now = Instant.EPOCH),
				state.isAvailableOffline(article(readHref = "/queue/a1/view?readlist=work", contentVersion = "v1"), now = Instant.EPOCH),
				state.isAvailableOffline(article(readHref = null, contentVersion = "v1"), now = Instant.EPOCH),
				state.isAvailableOffline(
					article(readHref = "/queue/a1/view", contentVersion = "v1", contentState = ContentState.Processing),
					now = Instant.EPOCH,
				),
				state.isAvailableOffline(article(readHref = "/queue/a1/view", contentVersion = "v1", contentState = null), now = Instant.EPOCH),
			),
		)
	}

	@Test
	fun `a badged row opens the page kept for it`() = runTest {
		val directory = folder.newFolder()
		pagesOn(directory).keepPage(readerUrl = keptReaderUrl("a1"), articleId = "a1", contentVersion = "v1")
		val viewModel = viewModel(readerPages = pagesOn(directory))
		runCurrent()

		val badged = viewModel.state.value.isAvailableOffline(article(readHref = "/queue/a1/view", contentVersion = "v1"), now = Instant.EPOCH)

		assertEquals(listOf(true, true), listOf(badged, viewModel.offlineSource(keptReaderUrl("a1")) is ReaderOfflineSource.Kept))
	}

	@Test
	fun `a page kept during a download marks the loaded row without reloading the list`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1", contentVersion = "v1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val pages = pagesOn(folder.newFolder())
		val viewModel = viewModel(readerPages = pages)
		viewModel.loadIfNeeded()
		runCurrent()
		val loaded = viewModel.state.value.articles.single()
		val before = viewModel.state.value.isAvailableOffline(loaded, now = Instant.EPOCH)
		val readsBefore = server.records("/queue").map { it.request.url.toString() }

		pages.keepPage(readerUrl = keptReaderUrl("a1"), articleId = "a1", contentVersion = "v1")
		runCurrent()

		assertEquals(
			listOf(false, true, readsBefore),
			listOf(before, viewModel.state.value.isAvailableOffline(loaded, now = Instant.EPOCH), server.records("/queue").map { it.request.url.toString() }),
		)
	}

	@Test
	fun `a state holder built after the offline files were deleted marks nothing available offline`() = runTest {
		val directory = folder.newFolder()
		val pages = pagesOn(directory)
		pages.keepPage(readerUrl = keptReaderUrl("a1"), articleId = "a1", contentVersion = "v1")
		val stored = article(readHref = "/queue/a1/view", contentVersion = "v1")
		val first = viewModel(readerPages = pages)
		runCurrent()
		val firstAnswer = first.state.value.isAvailableOffline(stored, now = Instant.EPOCH)
		directory.deleteRecursively()

		val second = viewModel(readerPages = pages)
		runCurrent()

		assertEquals(listOf(true, false), listOf(firstAnswer, second.state.value.isAvailableOffline(stored, now = Instant.EPOCH)))
	}

	// region Add-links help (client-side)

	@Test
	fun `the add-links help URL is the client-held help path with the app-shell marker`() = runTest {
		// The + control opens the help page at a path the client holds, resolved
		// against the API base — not a link discovered from the server — so it is
		// available before (and regardless of) any readlist load. It carries the
		// app-shell marker so the server serves it chromeless, with the deep-link
		// back to the native list this sheet intercepts.
		val viewModel = viewModel()

		assertEquals("${server.baseUrl}/help/add-links?shell=app", viewModel.addLinksHelpUrl)
	}

	// endregion

	// region Account appearance

	@Test
	fun `a fresh reading list carries no account appearance`() = runTest {
		val viewModel = viewModel()

		assertNull(
			"a new signed-in presentation starts with no account appearance, so the theme follows the system until this list's own load supplies one",
			viewModel.state.value.appearance,
		)
	}

	@Test
	fun `a loaded collection publishes the server's dark appearance`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), appearance = "dark"))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.loadIfNeeded()

		assertEquals("dark", viewModel.state.value.appearance)
	}

	@Test
	fun `a loaded collection publishes the server's light appearance`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), appearance = "light"))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.loadIfNeeded()

		assertEquals("light", viewModel.state.value.appearance)
	}

	@Test
	fun `a reading list built after another loaded a dark appearance starts without it`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), appearance = "dark"))
				else -> Stub.json(404, "{}")
			}
		}
		val previous = viewModel()
		previous.loadIfNeeded()
		assertEquals("precondition: the previous presentation adopted the account's dark appearance", "dark", previous.state.value.appearance)

		val next = viewModel()

		assertNull(
			"the next signed-in presentation owns a fresh list, so the previous account's appearance does not carry over",
			next.state.value.appearance,
		)
	}

	// endregion

	// region Locked account

	@Test
	fun `a refused collection invoke surfaces the server's messages`() = runTest {
		server.handle(lockedAccountHandler())
		val viewModel = viewModel()

		viewModel.refresh()
		viewModel.invoke(purgeAction)

		assertEquals(
			"the refusal message names the address to email",
			listOf(ServerMessage("warning", ServerMessage.Content("text/html", Fixtures.LOCKED_MESSAGE))),
			viewModel.state.value.messages,
		)
	}

	@Test
	fun `a successful refresh clears a stale refusal banner`() = runTest {
		server.handle(lockedAccountHandler())
		val viewModel = viewModel()

		viewModel.refresh()
		viewModel.invoke(purgeAction)
		assertEquals("precondition: a refused invoke shows the banner", 1, viewModel.state.value.messages.size)

		viewModel.refresh()

		assertEquals(
			"a locked account's reads still succeed, so a fresh load reconciles the stale banner",
			emptyList<ServerMessage>(),
			viewModel.state.value.messages,
		)
	}

	@Test
	fun `an invoke refused in a media type it cannot render surfaces the client's own words and leaves the row`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue/purge" ->
					Stub.json(403, """{ "class": ["error"], "properties": { "messages": [{ "type": "warning", "content": { "type": "text/markdown", "body": "**locked**" } }] } }""")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), total = 2))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()
		assertEquals("precondition: the two rows loaded", listOf("a1", "a2"), viewModel.articleIds)

		viewModel.invoke(purgeAction)

		assertEquals(
			"a message the client can't render is dropped rather than shown",
			emptyList<ServerMessage>(),
			viewModel.state.value.messages,
		)
		assertEquals(
			"but the refusal still reaches the user in the client's own words instead of vanishing",
			"Couldn't complete that.",
			viewModel.state.value.errorText,
		)
		assertEquals("a refused mutation changes nothing", listOf("a1", "a2"), viewModel.articleIds)
	}

	// endregion

	// region Save affordance gating

	@Test
	fun `the toolbar surfaces only the client add control for a default collection`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		assertEquals(
			"the client-side + control is present before any response advertises affordances",
			listOf("add-links-help"),
			viewModel.toolbarTokens,
		)

		viewModel.refresh()

		assertEquals(
			"the server's collection actions — save-article, the capture-only save-content, and the " +
				"field-requiring search — are all dropped client-side, leaving only the client + control",
			listOf("add-links-help"),
			viewModel.toolbarTokens,
		)
	}

	@Test
	fun `the toolbar keeps exactly one add control when the server also advertises add-links-help`() = runTest {
		// The + is client-owned and always injected. Should the server ever
		// re-advertise add-links-help (a rollback of the server change, or another
		// surface re-adding it), the client drops the server's same-token affordance so
		// the toolbar renders exactly one + — the client's canonical one — never a
		// duplicate. The server's advertised href differs so the survivor is identifiable.
		val serverAddLinksHelp = """, { "rel": ["add-links-help"], "href": "/help/legacy-add-links", "title": "Old help" }"""
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), extraLinks = serverAddLinksHelp))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()

		val addControls = viewModel.state.value.collectionAffordances.filter { it.token == "add-links-help" }
		assertEquals(
			"a server-advertised add-links-help is de-duped against the client-injected + — exactly one renders",
			1,
			addControls.size,
		)
		assertEquals(
			"the surviving + is the client's canonical control (its own help path), not the server's advertised href",
			AppConfig.ADD_LINKS_HELP_PATH,
			addControls.single().link?.href,
		)
	}

	@Test
	fun `the toolbar drops search because it is not invokable by a bare control`() = runTest {
		// The real server advertises `search` with fields the user must fill and no
		// pre-filled value; the app has no query UI for it, so the client must not
		// surface a control it cannot actually invoke (it would just open /queue in a
		// webview).
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()

		assertEquals(
			"a field-requiring action with no server value is not surfaced as a toolbar control",
			listOf("add-links-help"),
			viewModel.toolbarTokens,
		)
	}

	@Test
	fun `the toolbar excludes capture-only saves and structural links`() = runTest {
		// A collection carrying a navigable `save` link, structural `prev`/`next`
		// pagination links, and the capture-only saves: only the controls the client
		// can present as toolbar buttons survive. The structural rels the client
		// follows itself for pagination/identity never become user controls.
		val extraLinks = """
			, { "rel": ["save"], "href": "/save", "title": "Save a link" }
			, { "rel": ["prev"], "href": "/queue?page=0" }
			, { "rel": ["next"], "href": "/queue?page=2" }
		"""
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), extraLinks = extraLinks))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()

		assertEquals(
			"save-article, capture-only saves, the field-requiring search, and structural rels (self/root/prev/next) " +
				"never render; a navigable save link does, and the client + control is always appended",
			listOf("save", "add-links-help"),
			viewModel.toolbarTokens,
		)
	}

	@Test
	fun `the toolbar renders whatever actions the server offers`() = runTest {
		// A server advertising only a single bare-invokable action still drives a
		// control — the loop never gates on whether a known save action is present.
		val futureOnly = """{ "name": "purge-all", "title": "Purge", "href": "/queue/purge", "method": "POST" }"""
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), actionsJson = futureOnly))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()

		assertEquals(
			"a server offering an unknown bare-invokable action still renders its advertised controls",
			listOf("purge-all"),
			viewModel.state.value.collectionAffordances.mapNotNull { it.action?.name },
		)
	}

	@Test
	fun `the toolbar tracks the current response's affordances`() = runTest {
		val futureOnly = """{ "name": "purge-all", "title": "Purge", "href": "/queue/purge", "method": "POST" }"""
		val readlistGets = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" ->
					if (readlistGets.incrementAndGet() == 1) {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), actionsJson = futureOnly))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()
		assertEquals(
			"precondition: the first collection advertises no toolbar-presentable server action, so only the client + control shows",
			listOf("add-links-help"),
			viewModel.toolbarTokens,
		)

		viewModel.refresh()

		assertEquals(
			"the toolbar reflects the current response: a later collection's bare-invokable action renders alongside the client + control",
			listOf("purge-all", "add-links-help"),
			viewModel.toolbarTokens,
		)
	}

	@Test
	fun `loadMore retains the first-page toolbar when a paginated page advertises no actions`() = runTest {
		// A paginated (load-more) page only appends rows. When it advertises no
		// collection actions, the toolbar must neither clear nor flap to a page-scoped
		// set: the first page owns the toolbar for the whole scroll, so the controls
		// it discovered survive the load-more.
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2")), page = 2, actionsJson = ""))
				record.path == "/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), extraLinks = NEXT_LINK))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()
		assertEquals("precondition: the first-page load owns a toolbar (the client + control)", listOf("add-links-help"), viewModel.toolbarTokens)
		assertTrue("precondition: the first page advertises a next page", viewModel.state.value.hasMore)

		viewModel.loadMore()

		assertEquals("the second page's rows are appended", listOf("a1", "a2"), viewModel.articleIds)
		assertFalse("the last page advertises no next page", viewModel.state.value.hasMore)
		assertEquals(
			"an actionless paginated page leaves the first-page toolbar in place — it does not clear it",
			listOf("add-links-help"),
			viewModel.toolbarTokens,
		)
	}

	@Test
	fun `loadMore on a list with no next page issues no request`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		assertFalse("precondition: the only page advertises no next page", viewModel.state.value.hasMore)

		viewModel.loadMore()

		assertEquals("there is no href to follow, so nothing is fetched", 1, server.records("/queue").size)
		assertEquals(listOf("a1"), viewModel.articleIds)
	}

	@Test
	fun `two loadMore calls racing one another fetch the next page once`() = runTest {
		// The list's end-of-content trigger can fire repeatedly while a page is on
		// the wire; a page load already under way owns the href, so the second call
		// steps aside instead of appending the same rows twice.
		server.handle(twoPageHandler())
		val viewModel = viewModel()
		viewModel.refresh()

		val first = launch { viewModel.loadMore() }
		val second = launch { viewModel.loadMore() }
		first.join()
		second.join()

		assertEquals("one fetch of the next page", 1, server.records("/queue").count { it.page == "2" })
		assertEquals(listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
	}

	@Test
	fun `loadMore surfaces a failed page load and leaves the list in place`() = runTest {
		val nextPageDown = AtomicBoolean(true)
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" && nextPageDown.get() ->
					Stub.json(500, Fixtures.sirenError(code = "boom", message = "nope"))
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2))
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()

		viewModel.loadMore()

		assertEquals("nope", viewModel.state.value.errorText)
		assertEquals("a failed page load leaves the rows already on screen in place", listOf("a1", "a2"), viewModel.articleIds)
		assertTrue("the failed read did not consume the next href — the page is still owed", viewModel.state.value.hasMore)

		nextPageDown.set(false)
		viewModel.loadMore()

		assertEquals(
			"the failure released the in-flight guard, so the same page is retried on the next end-of-content trigger",
			listOf("a1", "a2", "a3", "a4"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `loadMore skips rows the list already holds and appends the rest in order`() = runTest {
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2"), Fixtures.article("a3")), page = 2))
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals("precondition: the first page is loaded", listOf("a1", "a2"), viewModel.articleIds)

		viewModel.loadMore()

		assertEquals(
			"a page boundary shifted by a save between the two reads repeats the row that closed page 1: " +
				"the rows on screen keep their order, the repeat is skipped, and only the new row is appended",
			listOf("a1", "a2", "a3"),
			viewModel.articleIds,
		)
		assertFalse("the last page advertises no next page", viewModel.state.value.hasMore)
	}

	@Test
	fun `invoking a collection action submits it and adopts the server's post-action collection`() = runTest {
		val readlistGets = AtomicInteger()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue/purge" && record.method == "POST" -> Stub.redirect(to = "/queue")
				record.path == "/queue" ->
					if (readlistGets.incrementAndGet() == 1) {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					} else {
						Stub.json(200, Fixtures.collection(emptyList()))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("a1"), viewModel.articleIds)

		viewModel.invoke(purgeAction)

		assertEquals("POST", server.records("/queue/purge").first().method)
		assertEquals("the reload reflects the server's post-invoke state", emptyList<String>(), viewModel.articleIds)
		assertNull("an action is invoked, never opened in the web view", viewModel.state.value.readerPresentation)
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `invoking a collection action surfaces a server error and leaves the list in place`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue/purge" -> Stub.json(500, Fixtures.sirenError(code = "boom", message = "nope"))
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()

		viewModel.invoke(purgeAction)

		assertEquals("a failed collection invoke leaves the current list", listOf("a1"), viewModel.articleIds)
		assertEquals("nope", viewModel.state.value.errorText)
	}

	@Test
	fun `invoking a collection action re-reads the list when the response is no collection`() = runTest {
		// A collection action whose 2xx response is not a Siren collection (a 204, or
		// a redirect to an HTML confirmation) carries no collection to adopt, so the
		// view model re-reads the entry point and adopts it to reflect the new server
		// state — the same absent-collection path a row action takes.
		val readlistGets = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue/purge" -> Stub(204)
				"/queue" ->
					if (readlistGets.incrementAndGet() == 1) {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					} else {
						Stub.json(200, Fixtures.collection(emptyList()))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("a1"), viewModel.articleIds)

		viewModel.invoke(purgeAction)

		assertEquals("with no collection to adopt, the invoke re-reads the entry point", 2, readlistGets.get())
		assertEquals("the re-read reflects the server's post-invoke state", emptyList<String>(), viewModel.articleIds)
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `open(link) publishes a web sheet with no row attached`() = runTest {
		val viewModel = viewModel()

		viewModel.open(SirenLink(rel = listOf("save"), href = "/save", title = "Save a link"))

		val presentation = checkNotNull(viewModel.state.value.readerPresentation)
		assertEquals("${server.baseUrl}/save?shell=app", presentation.readerUrl)
		assertNull("a navigable collection link is not tied to a row", presentation.articleId)
		assertEquals("a row-less sheet is keyed by its URL", "${server.baseUrl}/save?shell=app", presentation.id)
	}

	/** The server publishes the account href already carrying `?platform=ios`; the
	 * app adds its own capability marker on top, so the page comes back chromeless
	 * with a deep link the sheet can execute. Both markers must survive. */
	@Test
	fun `a row's reader and a collection link open with their own purpose`() = runTest {
		val viewModel = viewModel()

		viewModel.open(SirenLink(rel = listOf("save"), href = "/save", title = "Save a link"))

		assertEquals(ReaderSheetPurpose.Page, viewModel.state.value.readerPresentation?.purpose)
	}

	@Test
	fun `upload recovery opens the advertised href in the sheet as a recovery, with no row attached`() = runTest {
		val viewModel = viewModel()

		viewModel.openUploadRecovery(
			SirenLink(rel = listOf("upload-again"), href = "/upload?utm_source=app-card&utm_medium=internal&utm_content=failed-card", title = null),
		)

		val presentation = checkNotNull(viewModel.state.value.readerPresentation)
		assertEquals(
			"${server.baseUrl}/upload?utm_source=app-card&utm_medium=internal&utm_content=failed-card&shell=app",
			presentation.readerUrl,
		)
		assertEquals(ReaderSheetPurpose.UploadRecovery, presentation.purpose)
		assertNull("the recovery names no article", presentation.articleId)
	}

	@Test
	fun `a recovery sheet stays on its upload steps and closes on the return to the list, where a page sheet would load it`() = runTest {
		val viewModel = viewModel()
		val link = SirenLink(rel = listOf("upload-again"), href = "/upload", title = null)
		viewModel.openUploadRecovery(link)
		val recovery = checkNotNull(viewModel.state.value.readerPresentation)
		viewModel.open(link)
		val page = checkNotNull(viewModel.state.value.readerPresentation)
		val decide = { presentation: ReaderPresentation, path: String ->
			presentation.decideNavigation("${server.baseUrl}$path", true, false, false, presentation.readerUrl)
		}

		assertEquals(
			listOf(ReaderNavigationDecision.Allow, ReaderNavigationDecision.Close, ReaderNavigationDecision.Allow),
			listOf(decide(recovery, "/upload/abc/received"), decide(recovery, "/queue"), decide(page, "/queue")),
		)
	}

	@Test
	fun `opening a settings destination adds the shell marker once and keeps its fragment`() = runTest {
		val viewModel = viewModel()

		viewModel.openSettings(ReadlistDestination(label = "Create a readlist", href = "/newsletters?platform=android#create-readlist"))

		assertEquals(
			ReaderPresentation(
				readerUrl = "${server.baseUrl}/newsletters?platform=android&shell=app#create-readlist",
				articleId = null,
				purpose = ReaderSheetPurpose.Settings,
			),
			viewModel.state.value.readerPresentation,
		)
	}

	@Test
	fun `a destination on another origin opens nothing`() = runTest {
		val viewModel = viewModel()
		val elsewhere = listOf("https://example.org/newsletters", "mailto:help@example.org", "https://example.org/a b")

		assertEquals(
			elsewhere.map { null },
			elsewhere.map { href ->
				viewModel.openSettings(ReadlistDestination(label = "Connectors", href = href))
				viewModel.state.value.readerPresentation
			},
		)
	}

	@Test
	fun `a settings sheet keeps its own pages and cancels another site that nothing tapped`() = runTest {
		val viewModel = viewModel()
		viewModel.openSettings(ReadlistDestination(label = "Connectors", href = "/newsletters?platform=android"))
		val settings = checkNotNull(viewModel.state.value.readerPresentation)

		assertEquals(
			listOf(ReaderNavigationDecision.Allow, ReaderNavigationDecision.Cancel),
			listOf(
				settings.decideNavigation("${server.baseUrl}/newsletters?shell=app", true, true, false, settings.readerUrl),
				settings.decideNavigation("https://example.org/", true, false, false, settings.readerUrl),
			),
		)
	}

	@Test
	fun `a redirect in a settings sheet does not count as tapped`() = runTest {
		val viewModel = viewModel()
		viewModel.openSettings(ReadlistDestination(label = "Connectors", href = "/newsletters?platform=android"))
		val settings = checkNotNull(viewModel.state.value.readerPresentation)

		assertEquals(
			listOf(ReaderNavigationDecision.Allow, ReaderNavigationDecision.Cancel),
			listOf("${server.baseUrl}/login", "https://example.org/").map { url ->
				settings.decideNavigation(url, isMainFrame = true, isLinkActivated = true, isRedirect = true, currentUrl = settings.readerUrl)
			},
		)
	}

	@Test
	fun `a settings page is never recorded as an offline copy`() = runTest {
		val viewModel = viewModel()
		viewModel.openSettings(ReadlistDestination(label = "Connectors", href = "/newsletters?platform=android"))
		val settings = checkNotNull(viewModel.state.value.readerPresentation)

		viewModel.readerLoadChanged(settings, ReaderLoadPhase.Finished, ReaderCacheMode.PROTOCOL)
		viewModel.readerLoadChanged(ARTICLE_B, ReaderLoadPhase.Finished, ReaderCacheMode.PROTOCOL)
		runCurrent()

		assertEquals(
			listOf(ReaderOfflineSource.Missing, ReaderOfflineSource.CacheRecord),
			listOf(viewModel.offlineSource(settings.readerUrl), viewModel.offlineSource(READER_B)),
		)
	}

	@Test
	fun `a row's reader opens as an article`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()

		viewModel.openReader(viewModel.state.value.articles.single())

		assertEquals(ReaderSheetPurpose.Article, viewModel.state.value.readerPresentation?.purpose)
	}

	@Test
	fun `closing a recovery sheet after Continue keeps the unread tab and depth, shows the new upload and keeps the failed one`() = runTest {
		assertEquals(listOf("n1", "f1", "u2", "u3", "u4"), idsAfterRecovery(continued = true))
	}

	@Test
	fun `closing a recovery sheet before Continue shows nothing new`() = runTest {
		assertEquals(listOf("f1", "u2", "u3", "u4"), idsAfterRecovery(continued = false))
	}

	private suspend fun TestScope.idsAfterRecovery(continued: Boolean): List<String> {
		var uploaded = false
		server.handle { record ->
			val query = record.request.url.query.orEmpty()
			when {
				record.path == "/" -> Stub.redirect(to = "/queue?status=unread")
				record.path == "/queue" && query.contains("page=2") ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("u3"), Fixtures.article("u4")),
							page = 2,
							tabsJson = Fixtures.statusTabs(current = "unread"),
						),
					)
				record.path == "/queue" -> {
					val first = if (uploaded) listOf("n1", "f1", "u2") else listOf("f1", "u2")
					Stub.json(
						200,
						Fixtures.collection(first.map { Fixtures.article(it) }, extraLinks = NEXT_LINK, tabsJson = Fixtures.statusTabs(current = "unread")),
					)
				}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages of the unread tab", listOf("f1", "u2", "u3", "u4"), viewModel.articleIds)
		val tab = viewModel.selectedTabHref

		viewModel.openUploadRecovery(SirenLink(rel = listOf("upload-again"), href = "/upload", title = null))
		uploaded = continued
		viewModel.closeReader()
		viewModel.handleWebSheetDismissal()

		assertEquals("the tab is kept", tab, viewModel.selectedTabHref)
		assertNull(viewModel.state.value.readerPresentation)
		return viewModel.articleIds
	}

	@Test
	fun `open(link) keeps the server's own query and adds the app-shell marker`() = runTest {
		val viewModel = viewModel()

		viewModel.open(SirenLink(rel = listOf("account"), href = "/account?platform=ios", title = "Account"))

		assertEquals("${server.baseUrl}/account?platform=ios&shell=app", viewModel.state.value.readerPresentation?.readerUrl)
	}

	@Test
	fun `open(link) is a no-op for a foreign-scheme href`() = runTest {
		val viewModel = viewModel()

		viewModel.open(SirenLink(rel = listOf("save"), href = "mailto:hi@example.com", title = null))

		assertNull("an href the client can't resolve never opens a blank sheet", viewModel.state.value.readerPresentation)
	}

	@Test
	fun `open(link) is a no-op for a link advertised without an href`() = runTest {
		val viewModel = viewModel()

		viewModel.open(SirenLink(rel = listOf("save"), href = null, title = "Save a link"))

		assertNull("an unactionable link never opens a blank sheet", viewModel.state.value.readerPresentation)
	}

	// endregion

	// region Mark as read

	@Test
	fun `invoking update-status adopts the server's post-action collection`() = runTest {
		// The status POST redirects back to the collection; that followed body is
		// the post-action truth and replaces the list — the marked row is gone and
		// an item marked unread on the website (w1) appears without a refresh.
		val postAction = Fixtures.collection(listOf(Fixtures.article("a2"), Fixtures.article("w1")), total = 2)
		server.handle(markReadHandler(laterReadlist = postAction) { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("a1", "a2"), viewModel.articleIds)

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "update-status"))

		assertEquals(
			"the followed collection is adopted: the marked row is gone and a website-side unread item appears",
			listOf("a2", "w1"),
			viewModel.articleIds,
		)
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `invoking on a deep-scrolled list adopts the server's collection to the depth held`() = runTest {
		// Acting on a row after paginating re-reads and adopts the server's truth at
		// the depth held — not a hold that keeps the stale stitched list. The
		// post-action collection has moved its page boundary (a1 is gone, a2 now leads),
		// carries an external addition (a5), and advertises a *different* opaque next
		// href: the second page is followed from that fresh cursor, so reusing the old
		// `page=2` cursor (still served here) would produce a detectably different list.
		val marked = AtomicBoolean(false)
		val cursorNext = """, { "rel": ["next"], "href": "/queue?cursor=x" }"""
		server.handle { record ->
			when {
				record.path.endsWith("/status") -> {
					marked.set(true)
					Stub.redirect(to = "/queue")
				}
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.request.url.queryParameter("cursor") == "x" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a4"), Fixtures.article("a5")), page = 2))
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2))
				record.path == "/queue" && marked.get() ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2"), Fixtures.article("a3")), extraLinks = cursorNext))
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "update-status"))

		assertEquals(
			"the fresh collection is re-followed to the depth held from its own next cursor: moved boundary and the external a5 both land",
			listOf("a2", "a3", "a4", "a5"),
			viewModel.articleIds,
		)
		assertFalse("the fresh second page ends the list", viewModel.state.value.hasMore)
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `handleForeground on a deep-scrolled list holds position without reloading`() = runTest {
		// Returning to the foreground while deep-scrolled must not re-read the list —
		// that would collapse it to page 1 and lose the user's position. With no
		// share-sheet save recorded, the convergence no-ops (no extra GET), leaving
		// the paginated list intact.
		server.handle(twoPageHandler())
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		viewModel.handleForeground()

		assertEquals("a deep-scrolled foreground with no recorded save does not re-read the first page", 1, firstPageReads())
		assertEquals(
			"the paginated list is held in place — reconciliation waits for a pull-to-refresh or a recorded save",
			listOf("a1", "a2", "a3", "a4"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `invoking update-status keeps the row when it toggles back to unread`() = runTest {
		// A read item's update-status toggles to "unread", which stays in the
		// unread-only list — and the adopted post-action collection still carries
		// the row, so it stays in place.
		val readArticle = """
			{ "class": ["article"], "rel": ["item"],
				"properties": { "id": "a1", "url": "https://example.com/x", "status": "read" },
				"links": [{ "rel": ["read"], "href": "/queue/a1/view" }],
				"actions": [
					{ "name": "update-status", "href": "/queue/a1/status", "method": "POST", "type": "application/x-www-form-urlencoded", "fields": [{ "name": "status", "type": "text", "value": "unread" }] }
				] }
		"""
		server.handle { record ->
			when {
				record.path.endsWith("/status") -> Stub.redirect(to = "/queue")
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" -> Stub.json(200, Fixtures.collection(listOf(readArticle)))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("a1"), viewModel.articleIds)

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "update-status"))

		assertEquals("a toggle back to unread leaves the row in the unread-only list", listOf("a1"), viewModel.articleIds)
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `invoking sends the status field for update-status`() = runTest {
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "update-status"))

		val record = server.records("/queue/a1/status").first()
		assertEquals(
			"update-status carries the protocol-fixed status field, set to read",
			mapOf("status" to "read"),
			formFields(record.body),
		)
	}

	@Test
	fun `invoking leaves the list in place on a server error`() = runTest {
		server.handle(markReadHandler { Stub.json(500, Fixtures.sirenError(code = "boom", message = "nope")) })
		val viewModel = viewModel()
		viewModel.refresh()

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "update-status"))

		assertEquals(
			"a failed invocation leaves the current list in place — nothing was dropped ahead of the server",
			listOf("a1", "a2"),
			viewModel.articleIds,
		)
		assertEquals("nope", viewModel.state.value.errorText)
	}

	@Test
	fun `invoking an action advertised without an href surfaces the failure and leaves the list`() = runTest {
		// An href-less action builds no control and can't be followed: the generic
		// invoker refuses it as a decode failure, and — like any other failed invoke —
		// nothing is dropped ahead of the server.
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()
		val hrefless = SirenAction(name = "delete", href = null, method = "POST", title = null, type = null, fields = null)

		viewModel.invoke(hrefless)

		assertEquals(listOf("a1", "a2"), viewModel.articleIds)
		assertEquals("Could not read the server response.", viewModel.state.value.errorText)
	}

	@Test
	fun `invoking delete adopts the server's post-action collection`() = runTest {
		val readlistGets = AtomicInteger()
		server.handle { record ->
			when {
				record.path.endsWith("/delete") -> Stub.redirect(to = "/queue")
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" ->
					if (readlistGets.incrementAndGet() == 1) {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), total = 2))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2"))))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "delete"))

		assertEquals("the deleted item is gone from the adopted post-action collection", listOf("a2"), viewModel.articleIds)
	}

	@Test
	fun `invoking a removing action with no collection response re-reads and adopts the server's truth`() = runTest {
		// A delete whose 2xx response is not a Siren collection (a 204, or a redirect
		// to an HTML page) carries no re-list direction, so the view model re-reads
		// the entry point rather than inferring the removal from the action. The
		// re-read no longer lists the deleted row, so it drops — because the server's
		// own collection says so, not a client id guess.
		val readlistGets = AtomicInteger()
		server.handle { record ->
			when {
				record.path.endsWith("/delete") ->
					Stub(200, headers = mapOf("Content-Type" to "text/html"), body = "<!doctype html>".toByteArray())
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" ->
					if (readlistGets.incrementAndGet() == 1) {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), total = 2))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2"))))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "delete"))

		assertEquals(
			"the deleted row drops because the re-read's collection no longer lists it — not a local id removal",
			listOf("a2"),
			viewModel.articleIds,
		)
		assertEquals("the no-collection response triggered exactly one re-read", 2, readlistGets.get())
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `invoking a non-removing action with no collection response re-reads and keeps the still-listed row`() = runTest {
		// A response that is no collection carries no re-list direction, so the view
		// model re-reads the entry point for a non-removing action too. The re-read
		// still lists the row, so it stays — membership is the server's answer, never
		// the action's direction.
		val articleWithView = """
			{ "class": ["article"], "properties": { "id": "a1", "url": "https://example.com/x" },
				"actions": [{ "name": "view-original", "title": "Open original", "href": "/queue/a1/original", "method": "GET" }] }
		"""
		val readlistGets = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> {
					readlistGets.incrementAndGet()
					Stub.json(200, Fixtures.collection(listOf(articleWithView)))
				}
				"/queue/a1/original" -> Stub(200, headers = mapOf("Content-Type" to "text/html"), body = "<!doctype html>".toByteArray())
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("a1"), viewModel.articleIds)

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "view-original"))

		assertEquals("the re-read still lists the row, so a non-removing action leaves it in place", listOf("a1"), viewModel.articleIds)
		assertEquals("the no-collection response re-reads for a non-removing action too", 2, readlistGets.get())
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `readerStatusChanged converges with the server without inferring direction`() = runTest {
		// The reader's own POST already happened inside the webview, but the client
		// can't see which direction the toggle went, so it does not infer "read" and
		// drop a row — it re-reads the collection and adopts the server's truth, which
		// no longer lists the read item (a1) and brings in an item marked unread on
		// the website (w1).
		val postAction = Fixtures.collection(listOf(Fixtures.article("a2"), Fixtures.article("w1")), total = 2)
		server.handle(markReadHandler(laterReadlist = postAction) { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()

		viewModel.readerStatusChanged()

		assertEquals(
			"the server's re-read collection is adopted as truth; no row is dropped by inference",
			listOf("a2", "w1"),
			viewModel.articleIds,
		)
		assertEquals(
			"the reader already posted inside the webview; the app itself issues no POST — only the convergence GET",
			emptyList<String>(),
			server.records.mapNotNull { it.method }.filter { it == "POST" },
		)
	}

	@Test
	fun `a reader report during a foreground re-read still issues its own read`() = runTest {
		// A required reconciliation must not vanish behind a busy guard: the reader's
		// report always starts its read even while the foreground re-read is in flight.
		// The read sequence, not suppression, keeps the two ordered, so the list ends
		// on server truth and loading clears once both complete.
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()

		val foreground = launch { viewModel.handleForeground() }
		val readerReport = launch { viewModel.readerStatusChanged() }
		foreground.join()
		readerReport.join()

		assertEquals("setup's read, the foreground re-read, and the reader's own report — three reads", 3, firstPageReads())
		assertEquals(listOf("a1", "a2"), viewModel.articleIds)
		assertFalse(viewModel.state.value.isLoading)
	}

	// endregion

	// region Foreground refresh

	@Test
	fun `handleForeground converges the loaded list with the server`() = runTest {
		val postForeground = Fixtures.collection(
			listOf(Fixtures.article("a1"), Fixtures.article("a2"), Fixtures.article("w1")),
			total = 3,
		)
		server.handle(markReadHandler(laterReadlist = postForeground) { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("a1", "a2"), viewModel.articleIds)

		viewModel.handleForeground()

		assertEquals(
			"returning to the foreground re-reads the list, so a website-side change appears without pull-to-refresh",
			listOf("a1", "a2", "w1"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `handleForeground before the first load is a no-op`() = runTest {
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()

		viewModel.handleForeground()

		assertEquals(
			"at launch the initial load owns the fetch — the foreground hook does not race it with a second one",
			0,
			server.records.size,
		)
		assertEquals(emptyList<String>(), viewModel.articleIds)
	}

	@Test
	fun `a shallow foreground re-read steps aside for an in-flight refresh`() = runTest {
		// The same in-flight guard on the shallow path: a pull-to-refresh already on
		// the wire owns the first-page read, so the foreground adds no second one.
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()

		val pull = launch { viewModel.refresh() }
		val foreground = launch { viewModel.handleForeground() }
		pull.join()
		foreground.join()

		assertEquals("setup's read plus the pull-to-refresh — the foreground did not add a third", 2, firstPageReads())
		assertEquals(listOf("a1", "a2"), viewModel.articleIds)
	}

	@Test
	fun `handleForeground on a deep-scrolled list reloads when a share-sheet save is pending`() = runTest {
		// A share-sheet save recorded while the app was away is the one change worth
		// the same first-page reset a pull-to-refresh performs: the deep-scrolled
		// hold gives way, the list converges to the server's new first page — where
		// the fresh link is — and the marker is consumed so the next return holds
		// position again.
		val saved = AtomicBoolean(false)
		server.handle(
			twoPageHandler {
				val entities = if (saved.get()) {
					listOf(Fixtures.article("shared"), Fixtures.article("a1"), Fixtures.article("a2"))
				} else {
					listOf(Fixtures.article("a1"), Fixtures.article("a2"))
				}
				Stub.json(200, Fixtures.collection(entities, extraLinks = NEXT_LINK))
			},
		)
		val unseenSave = UnseenSave(folder.newFolder())
		val viewModel = viewModel(unseenSave = unseenSave)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		saved.set(true)
		unseenSave.record()
		viewModel.handleForeground()

		assertEquals(
			"a recorded share-sheet save resets the deep-scrolled list to the first page, where the new link is",
			listOf("shared", "a1", "a2"),
			viewModel.articleIds,
		)
		assertFalse("the reload consumed the marker — the next return holds position again", unseenSave.exists)
	}

	@Test
	fun `handleForeground on a deep-scrolled list re-reads only when a save is pending`() = runTest {
		server.handle(twoPageHandler())
		val unseenSave = UnseenSave(folder.newFolder())
		val viewModel = viewModel(unseenSave = unseenSave)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
		val requestsBeforeReturn = server.records.size

		viewModel.handleForeground()

		assertEquals("with no save recorded, a deep-scrolled return issues no request at all", requestsBeforeReturn, server.records.size)
		assertEquals(listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		unseenSave.record()
		viewModel.handleForeground()

		assertEquals("a recorded save is what lets the return re-read the first page", 2, firstPageReads())
		assertEquals("the re-read resets the list to the first page", listOf("a1", "a2"), viewModel.articleIds)
		assertTrue("the reset list can paginate again from its first page", viewModel.state.value.hasMore)
		assertFalse("the re-read consumed the marker", unseenSave.exists)
	}

	@Test
	fun `handleForeground with a pending save steps aside for an in-flight page load`() = runTest {
		// A pending-save reset that ran while `loadMore` had a page in flight would
		// let the stale append land on top of the fresh first page — a gap where
		// the boundary row was and a cursor pointing past rows never shown. The
		// reset waits for the next return instead, and the marker survives for it.
		server.handle(threePageHandler())
		val unseenSave = UnseenSave(folder.newFolder())
		val viewModel = viewModel(unseenSave = unseenSave)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
		unseenSave.record()

		// `loadMore` marks itself in flight before its first suspension, so the
		// foreground that follows finds it under way.
		val pageLoad = launch { viewModel.loadMore() }
		val foreground = launch { viewModel.handleForeground() }
		pageLoad.join()
		foreground.join()

		assertEquals("the setup read is the only first-page read; the foreground stepped aside", 1, firstPageReads())
		assertTrue("the marker survives, so the next return performs the reset", unseenSave.exists)
		assertEquals(
			"the list is exactly what the page loads composed — no reset landed under the append",
			listOf("a1", "a2", "a3", "a4", "a5", "a6"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `handleForeground with a pending save steps aside for an in-flight first-page load`() = runTest {
		// The same rule against the other in-flight load: a pull-to-refresh already
		// on the wire owns the first-page read, and its response consumes the marker.
		server.handle(threePageHandler())
		val unseenSave = UnseenSave(folder.newFolder())
		val viewModel = viewModel(unseenSave = unseenSave)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
		unseenSave.record()

		val pull = launch { viewModel.refresh() }
		val foreground = launch { viewModel.handleForeground() }
		pull.join()
		foreground.join()

		assertEquals("setup's read plus the pull-to-refresh — the foreground did not add a third", 2, firstPageReads())
		assertFalse("the pull-to-refresh showed first-page truth and consumed the marker", unseenSave.exists)
	}

	@Test
	fun `a failed foreground reset keeps the pending save marker for the next return`() = runTest {
		// If the reset's first-page read fails, nothing new was shown, so the marker
		// must remain — otherwise a transient error would silently forfeit the
		// automatic refresh for that save.
		val serverDown = AtomicBoolean(false)
		server.handle(
			twoPageHandler {
				if (serverDown.get()) {
					Stub.json(500, "{}")
				} else {
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
				}
			},
		)
		val unseenSave = UnseenSave(folder.newFolder())
		val viewModel = viewModel(unseenSave = unseenSave)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		unseenSave.record()
		serverDown.set(true)
		viewModel.handleForeground()

		assertEquals("the failed read is surfaced like any other failed refresh", "Server error 500.", viewModel.state.value.errorText)
		assertTrue("nothing new was shown, so the save is still owed a refresh", unseenSave.exists)
	}

	@Test
	fun `a paginated append leaves the pending save marker alone`() = runTest {
		// Loading a deeper page shows more of the same list, never a fresh first
		// page, so it must not consume the marker: the save is still unseen.
		server.handle(twoPageHandler())
		val unseenSave = UnseenSave(folder.newFolder())
		val viewModel = viewModel(unseenSave = unseenSave)
		viewModel.refresh()
		unseenSave.record()

		viewModel.loadMore()

		assertEquals(listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
		assertTrue("an append is not first-page truth — the save is still owed a refresh", unseenSave.exists)
	}

	@Test
	fun `the first-page load clears a pending save marker`() = runTest {
		// A save recorded while the app was dead is surfaced by the launch load
		// itself, so the marker must not survive it — otherwise the first paginated
		// return after launch would reset the list with nothing new to show.
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val unseenSave = UnseenSave(folder.newFolder())
		unseenSave.record()
		val viewModel = viewModel(unseenSave = unseenSave)

		viewModel.loadIfNeeded()

		assertEquals("the launch load itself surfaces the save", listOf("a1"), viewModel.articleIds)
		assertFalse(
			"first-page truth consumes the marker, so a later paginated return will not reset an already-current list",
			unseenSave.exists,
		)
	}

	@Test
	fun `loadIfNeeded issues no second read once the list is loaded`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.loadIfNeeded()

		assertEquals("a loaded list is not re-read by the launch-time hook", 1, firstPageReads())
		assertFalse(viewModel.state.value.isLoading)
	}

	// endregion

	// region Web sheet dismissal

	@Test
	fun `a web sheet dismissal on a deleted account funnels into onSessionExpired`() = runTest {
		// The user confirmed the account deletion inside the web sheet. Closing the
		// sheet must discover the dead session immediately — even deep-scrolled,
		// where the foreground converge is zero-network — and funnel into the
		// existing onSessionExpired sign-out, rather than leaving the deleted
		// account's cached list looking signed-in for the rest of the process.
		val accountDeleted = AtomicBoolean(false)
		server.handle(deletableAccountHandler(accountDeleted))
		var sessionExpired = false
		val viewModel = viewModel(onSessionExpired = { sessionExpired = true })
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		accountDeleted.set(true)
		viewModel.handleWebSheetDismissal()

		assertTrue(
			"the dismissal probe 401s against the deleted account, the refresh is rejected, and the failure reuses the existing onSessionExpired path",
			sessionExpired,
		)
		assertEquals(
			"the probe went through the normal 401 plumbing: one refresh attempt, rejected because deletion revoked the tokens",
			1,
			server.records("/oauth/token").size,
		)
	}

	@Test
	fun `a web sheet dismissal on a deep-scrolled list probes and adopts to the depth held`() = runTest {
		// Unlike the foreground converge — zero-network once the list has paginated —
		// the dismissal re-read must actually reach the server: it exists to discover
		// a session the sheet's own page just killed. A live session's deep-scrolled
		// list re-follows the fresh pages to the depth held rather than collapsing to
		// page 1: the probe's collection (here with a2 replaced by x2) is adopted at
		// depth, so a change made inside the sheet shows without a pull-to-refresh.
		val page1Gets = AtomicInteger()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2))
				record.path == "/queue" ->
					if (page1Gets.incrementAndGet() == 1) {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("x2")), extraLinks = NEXT_LINK))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		viewModel.handleWebSheetDismissal()

		assertEquals("the dismissal probe hits the network even when deep-scrolled", 2, page1Gets.get())
		assertEquals(
			"the probe's fresh collection is adopted to the depth held — x2 replaces a2, the deeper page is re-followed",
			listOf("a1", "x2", "a3", "a4"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `a web sheet dismissal on a shallow list converges with the server`() = runTest {
		// Closing the web sheet near the top adopts the fresh first page, so a
		// change the sheet's own page made (an item saved via the /save page, s1)
		// appears immediately — the probe doubles as the foreground reconciliation.
		val postDismissal = Fixtures.collection(
			listOf(Fixtures.article("a1"), Fixtures.article("a2"), Fixtures.article("s1")),
			total = 3,
		)
		server.handle(markReadHandler(laterReadlist = postDismissal) { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("a1", "a2"), viewModel.articleIds)

		viewModel.handleWebSheetDismissal()

		assertEquals(
			"a shallow list adopts the post-dismissal server truth, so a change made inside the sheet shows without pull-to-refresh",
			listOf("a1", "a2", "s1"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `a web sheet dismissal during a foreground re-read still issues its probe`() = runTest {
		// The dismissal probe exists to discover a session the sheet just killed, so it
		// must always reach the server — it does not step aside for an in-flight
		// foreground re-read. Both reads go out; the read sequence keeps them ordered.
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val viewModel = viewModel()
		viewModel.refresh()

		val foreground = launch { viewModel.handleForeground() }
		val dismissal = launch { viewModel.handleWebSheetDismissal() }
		foreground.join()
		dismissal.join()

		assertEquals("setup's read, the foreground re-read, and the dismissal's own probe — three reads", 3, firstPageReads())
		assertEquals(listOf("a1", "a2"), viewModel.articleIds)
		assertFalse(viewModel.state.value.isLoading)
	}

	// endregion

	// region Reader

	@Test
	fun `openReader publishes a presentation with the resolved URL and platform param`() = runTest {
		val viewModel = viewModel()

		viewModel.openReader(article(readHref = "/queue/a1/view"))

		val presentation = checkNotNull(viewModel.state.value.readerPresentation)
		assertEquals("a1", presentation.articleId)
		assertEquals(
			"the app appends ?platform=android so the server renders the reader chromeless in the webview",
			"${server.baseUrl}/queue/a1/view?platform=android",
			presentation.readerUrl,
		)
		assertEquals("a reader opened from a row is keyed by that row", "a1", presentation.id)
	}

	@Test
	fun `openReader is a no-op when the article has no read href`() = runTest {
		val viewModel = viewModel()

		viewModel.openReader(article(readHref = null))

		assertNull("a row with no read link is read-only", viewModel.state.value.readerPresentation)
	}

	@Test
	fun `openReader is a no-op for a foreign-scheme read href`() = runTest {
		val viewModel = viewModel()

		viewModel.openReader(article(readHref = "mailto:hi@example.com"))

		assertNull("an href the client can't act on is treated as absent", viewModel.state.value.readerPresentation)
	}

	@Test
	fun `closeReader takes the presentation down`() = runTest {
		val viewModel = viewModel()
		viewModel.openReader(article(readHref = "/queue/a1/view"))

		viewModel.closeReader()

		assertNull(viewModel.state.value.readerPresentation)
	}

	@Test
	fun `a finished online load makes its stored copy showable`() = runTest {
		val viewModel = viewModel()

		viewModel.readerLoadChanged(ARTICLE_A, ReaderLoadPhase.Finished, ReaderCacheMode.PROTOCOL)
		runCurrent()

		assertEquals(ReaderOfflineSource.CacheRecord, viewModel.offlineSource(READER_A))
	}

	@Test
	fun `an offline open prefers the page kept on disk over a cache record`() = runTest {
		val pages = pagesOn(folder.newFolder())
		pages.keepPage(readerUrl = READER_A, articleId = "a1", contentVersion = "v1")
		val viewModel = viewModel(readerPages = pages)
		viewModel.readerLoadChanged(ARTICLE_A, ReaderLoadPhase.Finished, ReaderCacheMode.PROTOCOL)
		runCurrent()

		val source = viewModel.offlineSource(READER_A)

		assertEquals("v1", (source as? ReaderOfflineSource.Kept)?.page?.contentVersion)
	}

	@Test
	fun `a finished load of a stored copy does not refresh its age`() = runTest {
		val viewModel = viewModel()

		viewModel.readerLoadChanged(ARTICLE_A, ReaderLoadPhase.Finished, ReaderCacheMode.STORED_COPY_FIRST)
		viewModel.readerLoadChanged(ARTICLE_B, ReaderLoadPhase.Finished, ReaderCacheMode.PROTOCOL)
		runCurrent()

		assertEquals(
			listOf(ReaderOfflineSource.Missing, ReaderOfflineSource.CacheRecord),
			listOf(viewModel.offlineSource(READER_A), viewModel.offlineSource(READER_B)),
		)
	}

	@Test
	fun `a failed online load does not record a copy`() = runTest {
		val viewModel = viewModel()

		viewModel.readerLoadChanged(ARTICLE_A, ReaderLoadPhase.Failed, ReaderCacheMode.PROTOCOL)
		viewModel.readerLoadChanged(ARTICLE_B, ReaderLoadPhase.Finished, ReaderCacheMode.PROTOCOL)
		runCurrent()

		assertEquals(
			listOf(ReaderOfflineSource.Missing, ReaderOfflineSource.CacheRecord),
			listOf(viewModel.offlineSource(READER_A), viewModel.offlineSource(READER_B)),
		)
	}

	@Test
	fun `mintReaderSession returns the cookie on success`() = runTest {
		server.handle { Stub(204, headers = mapOf("Set-Cookie" to "hutch_sid=sess-xyz; Path=/; HttpOnly")) }
		val viewModel = viewModel()

		val mint = viewModel.mintReaderSession()

		assertEquals(
			"a successful bootstrap concludes Minted with the session cookie",
			listOf("sess-xyz"),
			(mint as? ReaderSessionMint.Minted)?.cookies?.map { it.value },
		)
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `mintReaderSession concludes Failed and surfaces the error on failure`() = runTest {
		server.handle { Stub.json(500, Fixtures.sirenError(code = "boom", message = "nope")) }
		val viewModel = viewModel()

		val mint = viewModel.mintReaderSession()

		assertEquals("a failed bootstrap concludes Failed, so the sheet shows its unavailable view", ReaderSessionMint.Failed, mint)
		assertEquals("nope", viewModel.state.value.errorText)
	}

	@Test
	fun `mintReaderSession concludes Superseded when the open was cancelled`() = runTest {
		server.handle { Stub.json(500, Fixtures.sirenError(code = "boom", message = "nope")) }
		val viewModel = viewModel()

		// Switching articles cancels the superseded open's mint; the mint only
		// runs once cancellation is already observed, so whatever the bootstrap throws
		// belongs to an open nobody is watching.
		var mint: ReaderSessionMint? = null
		val supersededMint = launch(start = CoroutineStart.UNDISPATCHED) {
			try {
				awaitCancellation()
			} catch (_: CancellationException) {
			}
			mint = viewModel.mintReaderSession()
		}
		supersededMint.cancel()
		supersededMint.join()

		assertEquals("a cancelled mint belongs to an open the user already left", ReaderSessionMint.Superseded, mint)
		assertNull("a superseded open is not a failure to surface", viewModel.state.value.errorText)
	}

	@Test
	fun `rapidly switching articles leaves the second article openable`() = runTest {
		server.handle { Stub(204, headers = mapOf("Set-Cookie" to "hutch_sid=sess-b; Path=/; HttpOnly")) }
		val viewModel = viewModel()

		viewModel.openReader(article(readHref = "/queue/a1/view", id = "a1"))
		var firstOpen: ReaderSessionMint? = null
		val supersededMint = launch(start = CoroutineStart.UNDISPATCHED) {
			try {
				awaitCancellation()
			} catch (_: CancellationException) {
			}
			firstOpen = viewModel.mintReaderSession()
		}
		supersededMint.cancel()
		supersededMint.join()

		viewModel.openReader(article(readHref = "/queue/b1/view", id = "b1"))
		val secondOpen = viewModel.mintReaderSession()

		assertEquals(
			"the superseded first open stays retryable — it must not brand the reader \"Couldn't open the reader\"",
			ReaderBootstrap.Loading,
			ReaderBootstrap.after(checkNotNull(firstOpen)),
		)
		assertEquals(
			"the second open is authenticated by its own fresh session",
			listOf("sess-b"),
			(secondOpen as? ReaderSessionMint.Minted)?.cookies?.map { it.value },
		)
		assertEquals("b1", viewModel.state.value.readerPresentation?.articleId)
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `capturing the open blocked article heals it and reconciles the list`() = runTest {
		val postHeal = Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("h1")), total = 2)
		server.handle(blockedCaptureHandler(laterReadlist = postHeal))
		val healed = mutableListOf<String>()
		val viewModel = viewModel(healBlockedArticle = { url -> healed += url; HealBlockedOutcome.HEALED })
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureBlockedArticle()

		assertEquals("a landed upload ends the capture with a copy", CaptureEnding.Copied, ending)

		assertEquals(
			"the capture is keyed on the open row's own url, never the reader url hosting it",
			listOf("https://example.com/post"),
			healed,
		)
		assertEquals("a landed heal reconciles the list with the server's new truth", listOf("a1", "h1"), viewModel.articleIds)
	}

	@Test
	fun `capturing is a no-op without an open reader`() = runTest {
		server.handle(blockedCaptureHandler())
		val healed = mutableListOf<String>()
		val viewModel = viewModel(healBlockedArticle = { url -> healed += url; HealBlockedOutcome.HEALED })
		viewModel.refresh()

		val ending = viewModel.captureBlockedArticle()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals("nothing is rendered for an article the user is not reading", emptyList<String>(), healed)
		assertEquals(listOf("a1"), viewModel.articleIds)
	}

	@Test
	fun `capturing is a no-op when the open reader's row is no longer listed`() = runTest {
		server.handle(blockedCaptureHandler())
		val healed = mutableListOf<String>()
		val viewModel = viewModel(healBlockedArticle = { url -> healed += url; HealBlockedOutcome.HEALED })
		viewModel.refresh()
		viewModel.openReader(article(readHref = "/queue/gone/view", id = "gone"))

		val ending = viewModel.captureBlockedArticle()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals("a row the list no longer holds has no url to capture", emptyList<String>(), healed)
	}

	@Test
	fun `an empty capture tells the user and leaves the list alone`() = runTest {
		val postHeal = Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("h1")), total = 2)
		server.handle(blockedCaptureHandler(laterReadlist = postHeal))
		val viewModel = viewModel(healBlockedArticle = { HealBlockedOutcome.CAPTURE_WAS_EMPTY })
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureBlockedArticle()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals(
			"an origin hostile to automated fetches can refuse the on-device render too; the user is told, not left with a silent reload",
			"This device couldn't capture that page either — the site returned nothing to save.",
			viewModel.state.value.errorText,
		)
		assertEquals(
			"with nothing uploaded there is no new server truth to adopt — any re-read here would take the post-heal collection this stub serves from the second GET on",
			listOf("a1"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `a capture the server has no way to save tells the user`() = runTest {
		server.handle(blockedCaptureHandler())
		val viewModel = viewModel(healBlockedArticle = { HealBlockedOutcome.NO_SAVE_CONTENT_ACTION })
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureBlockedArticle()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals("The server offered no way to save the captured page.", viewModel.state.value.errorText)
		assertEquals(listOf("a1"), viewModel.articleIds)
	}

	@Test
	fun `a capture surfaces the server's refusal to the list`() = runTest {
		server.handle(blockedCaptureHandler())
		val refusal = listOf(ServerMessage("warning", ServerMessage.Content("text/html", Fixtures.LOCKED_MESSAGE)))
		val viewModel = viewModel(healBlockedArticle = { throw ApiError.Refused(refusal) })
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureBlockedArticle()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals(
			"a refused capture reuses the same server-authored message channel every other refused write does",
			refusal,
			viewModel.state.value.messages,
		)
	}

	@Test
	fun `a capture that cannot reach the network shows the offline sentence`() = runTest {
		server.handle(blockedCaptureHandler())
		val viewModel = viewModel(healBlockedArticle = { throw IOException() })
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureBlockedArticle()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER), viewModel.state.value.errorText)
	}

	@Test
	fun `a capture that fails without a message still names the failure`() = runTest {
		server.handle(blockedCaptureHandler())
		val viewModel = viewModel(healBlockedArticle = { throw IllegalStateException() })
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		viewModel.captureBlockedArticle()

		assertEquals("java.lang.IllegalStateException", viewModel.state.value.errorText)
	}

	@Test
	fun `a capture keeps running on the owner scope after the reader sheet closes`() = runTest {
		val postHeal = Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("h1")), total = 2)
		server.handle(blockedCaptureHandler(laterReadlist = postHeal))
		val release = CompletableDeferred<Unit>()
		val healed = mutableListOf<String>()
		val viewModel = viewModel(
			healBlockedArticle = { url ->
				healed += url
				release.await()
				HealBlockedOutcome.HEALED
			},
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ownerScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val readerScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = ownerScope.launch(start = CoroutineStart.UNDISPATCHED) { viewModel.captureBlockedArticle() }
		val readerJoin = readerScope.launch { job.join() }
		runCurrent()
		assertEquals(
			"precondition: the owner scope's capture of the open row is under way and the reader is joining it",
			listOf("https://example.com/post"),
			healed,
		)

		readerScope.cancel()
		readerJoin.join()

		release.complete(Unit)
		job.join()

		assertEquals(
			"cancelling the reader's join when the sheet closes does not cancel the owner-owned capture: it captures A exactly once",
			listOf("https://example.com/post"),
			healed,
		)
		assertEquals("the owner-scope capture reconciles the list once it lands", listOf("a1", "h1"), viewModel.articleIds)
		assertNull(viewModel.state.value.errorText)
		ownerScope.cancel()
	}

	@Test
	fun `a capture stays targeted on its own reader after another reader opens`() = runTest {
		val postHeal = Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("h1")), total = 2)
		server.handle(blockedCaptureHandler(laterReadlist = postHeal))
		val release = CompletableDeferred<Unit>()
		val healed = mutableListOf<String>()
		val viewModel = viewModel(
			healBlockedArticle = { url ->
				healed += url
				release.await()
				HealBlockedOutcome.HEALED
			},
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ownerScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = ownerScope.launch(start = CoroutineStart.UNDISPATCHED) { viewModel.captureBlockedArticle() }
		assertEquals(
			"precondition: the undispatched capture read the open row before it could be retargeted",
			listOf("https://example.com/post"),
			healed,
		)

		viewModel.closeReader()
		viewModel.openReader(article(readHref = "/queue/b1/view", id = "b1"))

		release.complete(Unit)
		job.join()

		assertEquals(
			"closing A and opening B never retargets the in-flight capture — it stays on A's own url",
			listOf("https://example.com/post"),
			healed,
		)
		assertEquals(
			"B stays open — the completing capture of A never becomes the capture target and never touches the reader",
			"b1",
			viewModel.state.value.readerPresentation?.articleId,
		)
		assertEquals("A's landed capture still reconciles the list with server truth", listOf("a1", "h1"), viewModel.articleIds)
		ownerScope.cancel()
	}

	@Test
	fun `a capture failing after its reader closed and another opened surfaces the failure without touching the open reader`() = runTest {
		server.handle(blockedCaptureHandler())
		val release = CompletableDeferred<Unit>()
		val healed = mutableListOf<String>()
		val viewModel = viewModel(
			healBlockedArticle = { url ->
				healed += url
				release.await()
				throw IOException()
			},
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ownerScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = ownerScope.launch(start = CoroutineStart.UNDISPATCHED) { viewModel.captureBlockedArticle() }
		viewModel.closeReader()
		viewModel.openReader(article(readHref = "/queue/b1/view", id = "b1"))

		release.complete(Unit)
		job.join()

		assertEquals("the capture that failed was still A's, not the reader open at completion", listOf("https://example.com/post"), healed)
		assertEquals("A's failure surfaces on the list banner", EnUsTranslations.text(TranslationKey.OFFLINE_BANNER), viewModel.state.value.errorText)
		assertEquals("B stays open through A's failure — the outcome never touches the open reader", "b1", viewModel.state.value.readerPresentation?.articleId)
		ownerScope.cancel()
	}

	@Test
	fun `disposing the signed-in screen during capture cancels it without an error banner`() = runTest {
		server.handle(blockedCaptureHandler())
		val release = CompletableDeferred<Unit>()
		val viewModel = viewModel(
			healBlockedArticle = {
				release.await()
				HealBlockedOutcome.HEALED
			},
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ownerScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = ownerScope.launch(start = CoroutineStart.UNDISPATCHED) { viewModel.captureBlockedArticle() }

		ownerScope.cancel()
		job.join()

		assertTrue("the disposed screen's capture job is cancelled", job.isCancelled)
		assertNull("a screen-disposal cancellation is unwound, never shown as a failure banner", viewModel.state.value.errorText)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertEquals("a capture cancelled before it landed reconciles nothing", listOf("a1"), viewModel.articleIds)
	}

	@Test
	fun `disposing the signed-in screen during the post-capture reload cancels without a banner and clears loading`() = runTest {
		val postHeal = Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("h1")), total = 2)
		val gate = Gate()
		val queueGets = AtomicInteger()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && queueGets.incrementAndGet() > 1 -> gate.holding(Stub.json(200, postHeal))
				record.path == "/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(
			healBlockedArticle = { HealBlockedOutcome.HEALED },
			ioDispatcher = Dispatchers.IO,
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ownerScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = ownerScope.launch(start = CoroutineStart.UNDISPATCHED) { viewModel.captureBlockedArticle() }
		awaitArrival(gate)
		assertTrue("precondition: the post-capture reconciliation reload is on the wire", viewModel.state.value.isLoading)

		ownerScope.cancel()
		gate.release()
		job.join()

		assertTrue("the disposed screen's capture job is cancelled", job.isCancelled)
		assertNull("a cancellation reaching the nested reload is unwound, not turned into a banner", viewModel.state.value.errorText)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertFalse("the reload's finally clears the loading state even when it is cancelled", viewModel.state.value.isLoading)
		ownerScope.cancel()
	}

	@Test
	fun `the open row is claimed for an automatic capture only once`() = runTest {
		server.handle(blockedCaptureHandler())
		val viewModel = viewModel()
		viewModel.refresh()
		val row = viewModel.state.value.articles.first()
		viewModel.openReader(row)

		assertTrue("the first offer for an open failed article starts its rescue", viewModel.claimAutomaticCapture())

		viewModel.closeReader()
		viewModel.openReader(row)

		assertFalse(
			"reopening the article offers the capture again, but this device already spent its one automatic attempt",
			viewModel.claimAutomaticCapture(),
		)
	}

	@Test
	fun `an offer that cannot start a capture spends no attempt`() = runTest {
		server.handle(blockedCaptureHandler())
		val viewModel = viewModel()

		assertFalse("with no reader open there is no article to rescue", viewModel.claimAutomaticCapture())
		viewModel.openReader(article(readHref = "/queue/a1/view", id = "a1"))
		assertFalse(
			"a reader open on an article the list does not hold has no row whose url the hidden render could load",
			viewModel.claimAutomaticCapture(),
		)

		viewModel.refresh()

		assertTrue(
			"neither declined offer spent the article's attempt, so the first one that can start a capture still gets it",
			viewModel.claimAutomaticCapture(),
		)
	}

	@Test
	fun `an automatic capture heals the open row and reconciles the list`() = runTest {
		val postHeal = Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("h1")), total = 2)
		server.handle(blockedCaptureHandler(laterReadlist = postHeal))
		val healed = mutableListOf<String>()
		val reported = mutableListOf<String>()
		val viewModel = viewModel(
			healArticleAutomatically = { url -> healed += url; HealBlockedOutcome.HEALED },
			reportAutomaticCaptureFailure = { reported += it },
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureArticleAutomatically()

		assertEquals("a landed upload ends the capture with a copy", CaptureEnding.Copied, ending)

		assertEquals(
			"the rescue goes through the automatic heal, keyed on the open row's own url, never the reader url hosting it",
			listOf("https://example.com/post"),
			healed,
		)
		assertEquals("a landed rescue reconciles the list exactly as a tapped one does", listOf("a1", "h1"), viewModel.articleIds)
		assertEquals(emptyList<String>(), reported)
	}

	@Test
	fun `an automatic capture is a no-op without an open reader`() = runTest {
		server.handle(blockedCaptureHandler())
		val healed = mutableListOf<String>()
		val reported = mutableListOf<String>()
		val viewModel = viewModel(
			healArticleAutomatically = { url -> healed += url; HealBlockedOutcome.HEALED },
			reportAutomaticCaptureFailure = { reported += it },
		)
		viewModel.refresh()

		val ending = viewModel.captureArticleAutomatically()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals("a reader closed before the render started leaves no article to render", emptyList<String>(), healed)
		assertEquals(emptyList<String>(), reported)
	}

	@Test
	fun `an automatic capture is a no-op when the open reader's row is no longer listed`() = runTest {
		server.handle(blockedCaptureHandler())
		val healed = mutableListOf<String>()
		val viewModel = viewModel(healArticleAutomatically = { url -> healed += url; HealBlockedOutcome.HEALED })
		viewModel.refresh()
		viewModel.openReader(article(readHref = "/queue/gone/view", id = "gone"))

		val ending = viewModel.captureArticleAutomatically()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals("a row the list no longer holds has no url to capture", emptyList<String>(), healed)
	}

	@Test
	fun `an empty automatic capture is reported without a banner`() = runTest {
		val postHeal = Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("h1")), total = 2)
		server.handle(blockedCaptureHandler(laterReadlist = postHeal))
		val reported = mutableListOf<String>()
		val viewModel = viewModel(
			healArticleAutomatically = { HealBlockedOutcome.CAPTURE_WAS_EMPTY },
			reportAutomaticCaptureFailure = { reported += it },
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureArticleAutomatically()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals(
			"the failure goes to the log, so a capture the reader never asked for is still diagnosable",
			listOf("This device couldn't capture that page either — the site returned nothing to save."),
			reported,
		)
		assertNull("the reader never asked for this capture, so its failure is not put in front of them", viewModel.state.value.errorText)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertEquals("with nothing uploaded there is no new server truth to adopt", listOf("a1"), viewModel.articleIds)
	}

	@Test
	fun `an automatic capture of an error page is reported without a banner`() = runTest {
		val postHeal = Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("h1")), total = 2)
		server.handle(blockedCaptureHandler(laterReadlist = postHeal))
		val reported = mutableListOf<String>()
		val viewModel = viewModel(
			healArticleAutomatically = { HealBlockedOutcome.PAGE_NOT_SERVED },
			reportAutomaticCaptureFailure = { reported += it },
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureArticleAutomatically()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals(
			listOf("This device couldn't load the article either — the site answered with an error page instead of it."),
			reported,
		)
		assertNull(viewModel.state.value.errorText)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertEquals(listOf("a1"), viewModel.articleIds)
	}

	@Test
	fun `an automatic capture the server refuses is reported without its messages`() = runTest {
		server.handle(blockedCaptureHandler())
		val refusal = listOf(ServerMessage("warning", ServerMessage.Content("text/html", Fixtures.LOCKED_MESSAGE)))
		val reported = mutableListOf<String>()
		val viewModel = viewModel(
			healArticleAutomatically = { throw ApiError.Refused(refusal) },
			reportAutomaticCaptureFailure = { reported += it },
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureArticleAutomatically()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals(
			"the log line carries a fixed label, never the server's text or the article's url",
			listOf("request failed"),
			reported,
		)
		assertTrue("a refusal of a capture the reader never asked for is not shown to them", viewModel.state.value.messages.isEmpty())
		assertNull(viewModel.state.value.errorText)
		assertEquals(listOf("a1"), viewModel.articleIds)
	}

	@Test
	fun `an automatic capture on an expired session still signs out`() = runTest {
		server.handle(blockedCaptureHandler())
		var expiries = 0
		val reported = mutableListOf<String>()
		val viewModel = viewModel(
			healArticleAutomatically = { throw ApiError.Unauthorized() },
			reportAutomaticCaptureFailure = { reported += it },
			onSessionExpired = { expiries += 1 },
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureArticleAutomatically()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals("a dead session signs the reader out whichever capture discovered it", 1, expiries)
		assertEquals("a sign-out is acted on, not logged as a failed capture", emptyList<String>(), reported)
	}

	@Test
	fun `an automatic capture without a token still signs out`() = runTest {
		server.handle(blockedCaptureHandler())
		var expiries = 0
		val reported = mutableListOf<String>()
		val viewModel = viewModel(
			healArticleAutomatically = { throw ApiError.NoToken() },
			reportAutomaticCaptureFailure = { reported += it },
			onSessionExpired = { expiries += 1 },
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ending = viewModel.captureArticleAutomatically()

		assertEquals("a capture that uploaded nothing tells the page no copy is coming", CaptureEnding.NotCopied, ending)

		assertEquals(1, expiries)
		assertEquals(emptyList<String>(), reported)
	}

	@Test
	fun `disposing the signed-in screen during an automatic capture cancels it without a report`() = runTest {
		server.handle(blockedCaptureHandler())
		val release = CompletableDeferred<Unit>()
		val reported = mutableListOf<String>()
		val viewModel = viewModel(
			healArticleAutomatically = {
				release.await()
				HealBlockedOutcome.HEALED
			},
			reportAutomaticCaptureFailure = { reported += it },
		)
		viewModel.refresh()
		viewModel.openReader(viewModel.state.value.articles.first())

		val ownerScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = ownerScope.launch(start = CoroutineStart.UNDISPATCHED) { viewModel.captureArticleAutomatically() }

		ownerScope.cancel()
		job.join()

		assertTrue("the disposed screen's capture job is cancelled", job.isCancelled)
		assertEquals("a cancellation is unwound, never logged as a failed capture", emptyList<String>(), reported)
		assertNull(viewModel.state.value.errorText)
		assertEquals(listOf("a1"), viewModel.articleIds)
	}

	// endregion

	// region Draining what the share target staged

	@Test
	fun `two foregrounds racing one another drain the staged readlist once`() = runTest {
		var drains = 0
		val viewModel = viewModel(
			drainUploadJobs = {
				drains += 1
				delay(200)
			},
		)

		val first = launch { viewModel.drainStagedUploads() }
		val second = launch { viewModel.drainStagedUploads() }
		first.join()
		second.join()

		assertEquals("a sweep already under way owns the readlist; the second one steps aside", 1, drains)
	}

	@Test
	fun `a later foreground drains again once the earlier sweep has finished`() = runTest {
		var drains = 0
		val viewModel = viewModel(drainUploadJobs = { drains += 1 })

		viewModel.drainStagedUploads()
		viewModel.drainStagedUploads()

		assertEquals("the in-flight guard is released when the sweep ends", 2, drains)
	}

	// endregion

	// region Session expiry & warnings

	@Test
	fun `a load whose refresh grant is rejected logs out without an error banner`() = runTest {
		var expired = false
		val viewModel = viewModel(onSessionExpired = { expired = true })
		server.handle { record ->
			if (record.path == "/oauth/token") Stub.json(400, """{"error":"invalid_grant"}""") else Stub.json(401, "{}")
		}

		viewModel.refresh()

		assertTrue("a 401 whose refresh grant is rejected logs the user out", expired)
		assertNull("a session-expiry logout is not shown as an error banner", viewModel.state.value.errorText)
	}

	@Test
	fun `a load whose refresh the server cannot serve right now keeps the reader signed in behind the banner`() = runTest {
		var expired = false
		val store = loggedInStore()
		val viewModel = viewModel(store = store, onSessionExpired = { expired = true })
		server.handle { record ->
			if (record.path == "/oauth/token") Stub.json(503, "{}") else Stub.json(401, "{}")
		}

		viewModel.refresh()

		assertFalse("a refresh the server could not serve is not a dead session", expired)
		assertEquals("Could not refresh the session. Please try again.", viewModel.state.value.errorText)
		assertEquals(OAuthTokens(AccessToken("access-1"), RefreshToken("refresh-1")), store.tokens)
	}

	@Test
	fun `a load with no stored token logs out without an error banner`() = runTest {
		var expired = false
		val viewModel = viewModel(store = TokenStore(RecordingTokenStorage()), onSessionExpired = { expired = true })
		server.handle { Stub.json(200, "{}") }

		viewModel.refresh()

		assertTrue("a missing token is the same dead session a rejected refresh is", expired)
		assertNull(viewModel.state.value.errorText)
		assertEquals("no request is made without a token", 0, server.records.size)
	}

	@Test
	fun `a collection warning populates the warning text`() = runTest {
		val warnedReadlist = """
			{
				"class": ["collection", "articles"],
				"properties": { "total": 1, "page": 1, "pageSize": 20, "warning": { "code": "not-saveable", "message": "Cannot save that link." } },
				"entities": [${Fixtures.article("a1")}],
				"links": [{ "rel": ["self"], "href": "/queue" }, { "rel": ["root"], "href": "/queue" }],
				"actions": []
			}
		"""
		server.handle { record -> if (record.path == "/") Stub.redirect(to = "/queue") else Stub.json(200, warnedReadlist) }
		val viewModel = viewModel()

		viewModel.refresh()

		assertEquals("Cannot save that link.", viewModel.state.value.warningText)
	}

	@Test
	fun `mintReaderSession concludes Offline and leaves the list alone when the server cannot be reached`() = runTest {
		val readlist = """
			{
				"class": ["collection", "articles"],
				"properties": { "total": 1, "page": 1, "pageSize": 20 },
				"entities": [${Fixtures.article("a1")}],
				"links": [{ "rel": ["self"], "href": "/queue" }, { "rel": ["root"], "href": "/queue" }],
				"actions": [{ "name": "create-session", "href": "/auth/session", "method": "POST" }]
			}
		"""
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, readlist)
				else -> Stub.json(404, "{}")
			}
		}
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		val before = viewModel.state.value

		network.down = true
		val mint = viewModel.mintReaderSession()

		assertEquals("a mint that cannot reach the server opens the stored copy", ReaderSessionMint.Offline, mint)
		assertEquals(
			"an unreachable mint leaves the list's own state, including its error text, as it was",
			before,
			viewModel.state.value,
		)
	}

	@Test
	fun `mintReaderSession follows the server's create-session action`() = runTest {
		val readlistWithSession = """
			{
				"class": ["collection", "articles"],
				"properties": { "total": 1, "page": 1, "pageSize": 20 },
				"entities": [${Fixtures.article("a1")}],
				"links": [{ "rel": ["self"], "href": "/queue" }, { "rel": ["root"], "href": "/queue" }],
				"actions": [{ "name": "create-session", "href": "/custom/session", "method": "POST" }]
			}
		"""
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, readlistWithSession)
				"/custom/session" -> Stub(204, headers = mapOf("Set-Cookie" to "sess=v; Path=/"))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()

		val mint = viewModel.mintReaderSession()

		assertEquals(
			"the discovered create-session action mints a session",
			listOf("v"),
			(mint as? ReaderSessionMint.Minted)?.cookies?.map { it.value },
		)
		assertEquals(
			"the reader session mint follows the discovered create-session action, not a hard-coded route",
			1,
			server.records("/custom/session").size,
		)
	}

	// endregion

	// region Banner dismissal

	@Test
	fun `dismissing the error banner clears it`() = runTest {
		server.handle { Stub.json(500, Fixtures.sirenError(code = "boom", message = "nope")) }
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals("precondition: the failed load shows its error", "nope", viewModel.state.value.errorText)

		viewModel.dismissError()

		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `dismissing the warning banner clears it`() = runTest {
		val warnedReadlist = """
			{
				"class": ["collection", "articles"],
				"properties": { "total": 1, "page": 1, "pageSize": 20, "warning": { "code": "not-saveable", "message": "Cannot save that link." } },
				"entities": [${Fixtures.article("a1")}],
				"links": [{ "rel": ["self"], "href": "/queue" }, { "rel": ["root"], "href": "/queue" }],
				"actions": []
			}
		"""
		server.handle { record -> if (record.path == "/") Stub.redirect(to = "/queue") else Stub.json(200, warnedReadlist) }
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals("precondition: the load shows its warning", "Cannot save that link.", viewModel.state.value.warningText)

		viewModel.dismissWarning()

		assertNull(viewModel.state.value.warningText)
	}

	@Test
	fun `dismissing the messages banner clears it`() = runTest {
		server.handle(lockedAccountHandler())
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.invoke(purgeAction)
		assertEquals("precondition: a refused invoke shows the banner", 1, viewModel.state.value.messages.size)

		viewModel.dismissMessages()

		assertEquals(emptyList<ServerMessage>(), viewModel.state.value.messages)
	}

	// endregion

	// region Adopting to the depth held

	@Test
	fun `a deeper hop failure during adoption keeps the fetched pages and the retry cursor`() = runTest {
		// Re-reading a three-deep list adopts page 1 and page 2, then the third hop
		// fails: only the pages actually fetched are applied, the failure is surfaced,
		// and the last successful page's next link stays so ordinary pagination retries
		// the owed page.
		val page3Down = AtomicBoolean(false)
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "3" ->
					if (page3Down.get()) {
						Stub.json(500, Fixtures.sirenError(code = "boom", message = "hop three failed"))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a5"), Fixtures.article("a6")), page = 3))
					}
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), extraLinks = PAGE_3_LINK, page = 2))
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		viewModel.loadMore()
		assertEquals("precondition: three pages are loaded", listOf("a1", "a2", "a3", "a4", "a5", "a6"), viewModel.articleIds)

		page3Down.set(true)
		viewModel.readerStatusChanged()

		assertEquals(
			"only the pages fetched before the failing hop are applied — the stitched list shrinks to them",
			listOf("a1", "a2", "a3", "a4"),
			viewModel.articleIds,
		)
		assertEquals("the failed hop is surfaced", "hop three failed", viewModel.state.value.errorText)
		assertTrue("the last successful page's next link stands, so pagination can retry the owed page", viewModel.state.value.hasMore)

		page3Down.set(false)
		viewModel.loadMore()

		assertEquals(
			"the retained retry cursor lets ordinary pagination pull the owed page",
			listOf("a1", "a2", "a3", "a4", "a5", "a6"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `a shorter fresh collection on adoption replaces the longer stitched list`() = runTest {
		// The server shed a page between reads: the re-read is a single page with no
		// next, so adoption stops at it and the list shrinks to server truth rather
		// than keeping the now-gone deeper rows.
		val shrunk = AtomicBoolean(false)
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2))
				record.path == "/queue" ->
					if (shrunk.get()) {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		shrunk.set(true)
		viewModel.readerStatusChanged()

		assertEquals("the shorter fresh collection replaces the longer stitched list", listOf("a1"), viewModel.articleIds)
		assertFalse("the fresh single page advertises no next page", viewModel.state.value.hasMore)
	}

	@Test
	fun `adoption dedups a row that repeats across the fresh pages`() = runTest {
		// A boundary shift between reads repeats the row closing page 1 at the head of
		// page 2; the stable-id append drops the repeat, so the re-followed collection
		// keeps each row once.
		val boundaryShifted = AtomicBoolean(false)
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					if (boundaryShifted.get()) {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2"), Fixtures.article("a3")), page = 2))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2))
					}
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		boundaryShifted.set(true)
		viewModel.readerStatusChanged()

		assertEquals("the repeated boundary row is applied once across the re-followed pages", listOf("a1", "a2", "a3"), viewModel.articleIds)
	}

	// endregion

	// region Ordering overlapping reads

	@Test
	fun `a page load in flight when a mutation is adopted is dropped, not appended`() = runTest {
		// A loadMore from a pre-mutation cursor is still on the wire when a mutation
		// re-reads and adopts the fresh collection to the depth held. The stale page,
		// released afterward, belongs to a superseded list version and is dropped
		// rather than stitched onto the fresh one.
		val gate = Gate()
		val marked = AtomicBoolean(false)
		server.handle { record ->
			when {
				record.path.endsWith("/status") -> {
					marked.set(true)
					Stub.redirect(to = "/queue")
				}
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "3" ->
					gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a5"), Fixtures.article("a6")), page = 3)))
				record.path == "/queue" && record.page == "2" ->
					Stub.json(
						200,
						Fixtures.collection(
							if (marked.get()) listOf(Fixtures.article("a4"), Fixtures.article("a5")) else listOf(Fixtures.article("a3"), Fixtures.article("a4")),
							extraLinks = PAGE_3_LINK,
							page = 2,
						),
					)
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							if (marked.get()) listOf(Fixtures.article("a2"), Fixtures.article("a3")) else listOf(Fixtures.article("a1"), Fixtures.article("a2")),
							extraLinks = NEXT_LINK,
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
		val toggle = advertisedAction(viewModel.state.value.articles[0], "update-status")

		val more = launch { viewModel.loadMore() }
		awaitArrival(gate)
		viewModel.invoke(toggle)
		assertEquals(
			"precondition: the mutation's collection is adopted and re-followed to the depth held",
			listOf("a2", "a3", "a4", "a5"),
			viewModel.articleIds,
		)

		gate.release()
		more.join()

		assertEquals(
			"the page requested from the pre-mutation cursor is dropped, not appended onto the fresh list",
			listOf("a2", "a3", "a4", "a5"),
			viewModel.articleIds,
		)
		assertTrue("the fresh second page's next link stands, not the stale page's end of list", viewModel.state.value.hasMore)
	}

	@Test
	fun `a mutation with no collection re-reads past a refresh in flight and the stale refresh is dropped`() = runTest {
		// A pull-to-refresh is on the wire when a delete answered with no collection
		// re-reads the entry point and adopts the post-delete truth. The refresh,
		// carrying the pre-delete list, lands late — its older read is refused, so it
		// cannot repaint the deleted row.
		val gate = Gate()
		val queueGets = AtomicInteger()
		val deleted = AtomicBoolean(false)
		server.handle { record ->
			when {
				record.path.endsWith("/delete") -> {
					deleted.set(true)
					Stub(200, headers = mapOf("Content-Type" to "text/html"), body = "<!doctype html>".toByteArray())
				}
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" -> {
					val collection = Stub.json(
						200,
						Fixtures.collection(
							if (deleted.get()) listOf(Fixtures.article("a2")) else listOf(Fixtures.article("a1"), Fixtures.article("a2")),
							total = 2,
						),
					)
					if (queueGets.incrementAndGet() == 2) gate.holding(collection) else collection
				}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		val deleteAction = advertisedAction(viewModel.state.value.articles[0], "delete")

		val pull = launch { viewModel.refresh() }
		awaitArrival(gate)
		viewModel.invoke(deleteAction)
		assertEquals("precondition: the post-mutation re-read is adopted despite the refresh in flight", listOf("a2"), viewModel.articleIds)

		gate.release()
		pull.join()

		assertEquals("the pre-mutation refresh landing late is dropped, not painting the deleted row back", listOf("a2"), viewModel.articleIds)
		assertFalse(viewModel.state.value.isLoading)
	}

	@Test
	fun `an older read landing first still yields to the newer read that replaces it`() = runTest {
		// Both a refresh and a reader report are parked mid-read. The older refresh is
		// released first and lands — but loading stays true because the newer report is
		// still in flight, and when it lands its higher read sequence replaces the
		// older one. Starting a newer read never invalidates an older one; only a newer
		// one that has actually applied does.
		val refreshGate = Gate()
		val reportGate = Gate()
		val queueGets = AtomicInteger()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" ->
					when (queueGets.incrementAndGet()) {
						2 -> refreshGate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("x1")))))
						3 -> reportGate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("y1")))))
						else -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()

		val older = launch { viewModel.refresh() }
		awaitArrival(refreshGate)
		val newer = launch { viewModel.readerStatusChanged() }
		awaitArrival(reportGate)

		refreshGate.release()
		older.join()
		assertEquals("the older read landed first", listOf("x1"), viewModel.articleIds)
		assertTrue("loading stays true because the newer read is still in flight", viewModel.state.value.isLoading)

		reportGate.release()
		newer.join()
		assertEquals("the newer read's higher sequence replaces the older collection", listOf("y1"), viewModel.articleIds)
		assertFalse(viewModel.state.value.isLoading)
	}

	@Test
	fun `a failed newer read does not advance the applied sequence`() = runTest {
		// A newer read fails before it can apply. Its failure must not advance the
		// applied sequence, so an older read still in flight — released afterward —
		// applies rather than being wrongly refused as stale.
		val gate = Gate()
		val queueGets = AtomicInteger()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" ->
					when (queueGets.incrementAndGet()) {
						2 -> gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("x1")))))
						3 -> Stub.json(500, Fixtures.sirenError(code = "boom", message = "nope"))
						else -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()

		val older = launch { viewModel.refresh() }
		awaitArrival(gate)
		val newer = launch { viewModel.readerStatusChanged() }
		newer.join()
		assertEquals("the newer read failed and applied nothing", listOf("a1"), viewModel.articleIds)
		assertEquals("nope", viewModel.state.value.errorText)

		gate.release()
		older.join()

		assertEquals(
			"the older read applies because the failed newer read never advanced the applied sequence",
			listOf("x1"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `an older adoption's deeper hop landing late is rejected wholesale with its hop error`() = runTest {
		// An older reconciliation has read its first page and is fetching a deeper hop
		// when a newer one completes and replaces the collection. When the older hop
		// finishes — as a failure — the whole older replacement is refused: neither its
		// rows nor its deferred hop error reach the list.
		val hopGate = Gate()
		val page1Gets = AtomicInteger()
		val hopGets = AtomicInteger()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					when (hopGets.incrementAndGet()) {
						1 -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2))
						2 -> hopGate.holding(Stub.json(500, Fixtures.sirenError(code = "boom", message = "stale hop failed")))
						else -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("b3"), Fixtures.article("b4")), page = 2))
					}
				record.path == "/queue" ->
					when (page1Gets.incrementAndGet()) {
						3 -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("b1"), Fixtures.article("b2")), extraLinks = NEXT_LINK))
						else -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
					}
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages are loaded", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		val older = launch { viewModel.readerStatusChanged() }
		awaitArrival(hopGate)
		val newer = launch { viewModel.readerStatusChanged() }
		newer.join()
		assertEquals("precondition: the newer reconciliation replaced the list", listOf("b1", "b2", "b3", "b4"), viewModel.articleIds)

		hopGate.release()
		older.join()

		assertEquals(
			"the older adoption's late hop is rejected wholesale — the newer collection stands",
			listOf("b1", "b2", "b3", "b4"),
			viewModel.articleIds,
		)
		assertNull("the superseded older adoption's deferred hop error is not surfaced", viewModel.state.value.errorText)
	}

	@Test
	fun `cancelling a first-page load unwinds without an error banner`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" -> gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)

		val screenScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = screenScope.launch { viewModel.refresh() }
		awaitArrival(gate)
		assertTrue("precondition: the first-page load is on the wire", viewModel.state.value.isLoading)

		screenScope.cancel()
		gate.release()
		job.join()

		assertTrue("the disposed screen's first-page load is cancelled", job.isCancelled)
		assertNull("a cancelled first-page load is unwound, never turned into a banner", viewModel.state.value.errorText)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertFalse("the read's finally clears the loading state even when it is cancelled", viewModel.state.value.isLoading)
		assertEquals("a cancelled first-page load applies nothing", emptyList<String>(), viewModel.articleIds)
	}

	@Test
	fun `cancelling loadMore while its page is on the wire unwinds without an error banner`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2)))
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		assertEquals("precondition: the first page loaded and advertises a next page", listOf("a1", "a2"), viewModel.articleIds)

		val loadMoreScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = loadMoreScope.launch { viewModel.loadMore() }
		awaitArrival(gate)

		loadMoreScope.cancel()
		gate.release()
		job.join()

		assertTrue("the torn-down load-more effect's page load is cancelled", job.isCancelled)
		assertNull(
			"the LaunchedEffect(articles.size) driving loadMore is torn down when a concurrent replacing read changes the " +
				"list; that cancellation unwinds instead of painting a banner a later append would never clear",
			viewModel.state.value.errorText,
		)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertEquals("a cancelled page load appends nothing", listOf("a1", "a2"), viewModel.articleIds)
	}

	@Test
	fun `cancelling an action invoke while it is on the wire unwinds without an error banner`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue/purge" -> gate.holding(Stub.json(200, Fixtures.collection(emptyList())))
				record.path == "/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()

		val screenScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = screenScope.launch { viewModel.invoke(purgeAction) }
		awaitArrival(gate)
		assertTrue("precondition: the invoke is on the wire", viewModel.state.value.isLoading)

		screenScope.cancel()
		gate.release()
		job.join()

		assertTrue("the disposed screen's invoke is cancelled", job.isCancelled)
		assertNull("a cancelled invoke is unwound, never turned into a banner", viewModel.state.value.errorText)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertFalse("the read's finally clears the loading state even when it is cancelled", viewModel.state.value.isLoading)
		assertEquals("a cancelled invoke leaves the list in place", listOf("a1"), viewModel.articleIds)
	}

	@Test
	fun `cancelling a deeper adoption hop unwinds without an error banner`() = runTest {
		val gate = Gate()
		val page2Gets = AtomicInteger()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					if (page2Gets.incrementAndGet() > 1) {
						gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2)))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a3"), Fixtures.article("a4")), page = 2))
					}
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2")), extraLinks = NEXT_LINK))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: a two-page list is held", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)

		val screenScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = screenScope.launch { viewModel.readerStatusChanged() }
		awaitArrival(gate)

		screenScope.cancel()
		gate.release()
		job.join()

		assertTrue("the disposed screen's deeper-hop reload is cancelled", job.isCancelled)
		assertNull(
			"a cancellation during a deeper adoption hop is rethrown ahead of the hop-failure handler, so a disposed " +
				"deep-scrolled screen never paints a banner",
			viewModel.state.value.errorText,
		)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertFalse("the reload's finally clears the loading state even when it is cancelled", viewModel.state.value.isLoading)
		assertEquals("a cancelled reload applies nothing over the held list", listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
	}

	// endregion

	// region Readlists and share destinations

	/** Serves a two-readlist world: mainline "All" at `/queue` and "Work" at
	 * `/queue?queue=work`, each advertising the tab strip and the readlist set with
	 * itself marked current. */
	private fun readlistedHandler(
		workTabsJson: String = Fixtures.tabs(currentLabel = "To Read", queue = "/queue?queue=work"),
	): (Record) -> Stub = { record ->
		when {
			record.path == "/" -> Stub.redirect(to = "/queue")
			record.path == "/queue" && record.request.url.query == "queue=work" ->
				Stub.json(
					200,
					Fixtures.collection(
						listOf(Fixtures.article("w1")),
						tabsJson = workTabsJson,
						readlistsJson = Fixtures.readlists(current = "/queue?queue=work"),
					),
				)
			record.path == "/queue" ->
				Stub.json(
					200,
					Fixtures.collection(
						listOf(Fixtures.article("a1")),
						tabsJson = Fixtures.tabs(currentLabel = "To Read", queue = "/queue"),
						readlistsJson = Fixtures.readlists(current = "/queue"),
					),
				)
			else -> Stub.json(404, "{}")
		}
	}

	private fun ReadingListViewModel.readlist(href: String) =
		state.value.readlists.first { it.href == href }

	@Test
	fun `a loaded collection publishes the readlists and marks the current one selected`() = runTest {
		server.handle(readlistedHandler())
		val viewModel = viewModel()

		viewModel.loadIfNeeded()

		assertEquals(listOf("All", "Work"), viewModel.state.value.readlists.map { it.label })
		assertEquals("/queue", viewModel.state.value.selectedReadlistHref)
		assertEquals("All", viewModel.state.value.currentReadlistLabel)
		assertTrue("two readlists earn the switcher", viewModel.state.value.offersReadlistSwitching)
	}

	@Test
	fun `a single readlist offers no switcher and no drop row`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(
					200,
					Fixtures.collection(
						listOf(Fixtures.article("a1")),
						tabsJson = Fixtures.tabs(queue = "/queue"),
						readlistsJson = """{ "label": "All", "rel": "current", "href": "/queue" }""",
					),
				)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.loadIfNeeded()

		assertFalse("one readlist earns no switcher", viewModel.state.value.offersReadlistSwitching)
		assertNull("and no drop row, because there is nowhere else a share could drop", viewModel.state.value.sharedArticlesDrop)
	}

	@Test
	fun `the menu badges mainline and chosen share destinations`() = runTest {
		server.handle(readlistedHandler())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		assertEquals(
			"mainline is a share target from the start; the extra is not until chosen",
			listOf(true, false),
			viewModel.state.value.readlistMenu.map { it.isShareTarget },
		)

		viewModel.toggleSharedArticlesDrop(viewModel.readlist("/queue?queue=work"))

		assertEquals(
			"the chosen extra is now badged",
			listOf(true, true),
			viewModel.state.value.readlistMenu.map { it.isShareTarget },
		)
	}

	@Test
	fun `the drop row is offered on the landing tab and shows mainline locked and ticked`() = runTest {
		server.handle(readlistedHandler())
		val viewModel = viewModel()

		viewModel.loadIfNeeded()

		assertEquals(
			"on mainline's landing tab the drop row is the locked, always-ticked mainline",
			SharedArticlesDrop.Always("All"),
			viewModel.state.value.sharedArticlesDrop,
		)
	}

	@Test
	fun `the drop row is hidden on a tab other than the landing one`() = runTest {
		// The Work collection lands on its "Read" tab, not "To Read" — a shared article
		// never arrives already read, so the checkbox would promise what the tab can't keep.
		server.handle(readlistedHandler(workTabsJson = Fixtures.tabs(currentLabel = "Read", queue = "/queue?queue=work")))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work")

		assertNull(viewModel.state.value.sharedArticlesDrop)
		assertTrue("the switcher stays — switching readlists is not tab-bound", viewModel.state.value.offersReadlistSwitching)
	}

	@Test
	fun `selecting a different readlist loads it, clears the old rows, and names it`() = runTest {
		server.handle(readlistedHandler())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		assertEquals(listOf("a1"), viewModel.articleIds)

		viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work")

		assertEquals(listOf("w1"), viewModel.articleIds)
		assertEquals("/queue?queue=work", viewModel.state.value.selectedReadlistHref)
		assertEquals("Work", viewModel.state.value.currentReadlistLabel)
		assertEquals("the drop row follows to the newly selected readlist", "Work", viewModel.state.value.sharedArticlesDrop?.choice?.label)
	}

	@Test
	fun `re-selecting the current readlist does not reload`() = runTest {
		server.handle(readlistedHandler())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		val readsBefore = server.records("/queue").size

		viewModel.select(identity = "/queue", href = "/queue")

		assertEquals("re-selecting the readlist already shown issues no read", readsBefore, server.records("/queue").size)
	}

	@Test
	fun `a loaded current readlist is remembered`() = runTest {
		server.handle(readlistedHandler())
		val storage = InMemoryReaderChoiceStorage()
		val lastViewed = LastViewedReadlist(storage)
		val viewModel = viewModel(lastViewed = lastViewed)

		viewModel.loadIfNeeded()
		viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work")

		assertEquals("the server-confirmed current readlist is remembered for next launch", "/queue?queue=work", lastViewed.href)
	}

	@Test
	fun `toggling a drop destination ticks and unticks it`() = runTest {
		server.handle(readlistedHandler())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work")
		assertEquals(false, viewModel.state.value.sharedArticlesDrop?.showsTick)

		viewModel.toggleSharedArticlesDrop(viewModel.readlist("/queue?queue=work"))
		assertEquals("the drop box on screen is now ticked", true, viewModel.state.value.sharedArticlesDrop?.showsTick)

		viewModel.toggleSharedArticlesDrop(viewModel.readlist("/queue?queue=work"))
		assertEquals("and unticked again", false, viewModel.state.value.sharedArticlesDrop?.showsTick)
	}

	@Test
	fun `a foreground re-reads the share choice into state with no network read`() = runTest {
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2")), page = 2))
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("a1")),
							extraLinks = NEXT_LINK,
							tabsJson = Fixtures.tabs(queue = "/queue"),
							readlistsJson = Fixtures.readlists(current = "/queue"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
		val viewModel = viewModel(shareTarget = shareTarget)
		viewModel.loadIfNeeded()
		viewModel.loadMore()
		val readsBefore = firstPageReads()

		// A choice written elsewhere (the share target) while the app was away.
		shareTarget.record(setOf("/queue?queue=work"))
		viewModel.handleForeground()

		assertEquals("a deep-scrolled foreground with no unseen save does not re-fetch", readsBefore, firstPageReads())
		assertEquals(
			"but the newly written share choice appears in state",
			setOf("/queue?queue=work"),
			viewModel.state.value.shareTargetHrefs,
		)
	}

	@Test
	fun `a neutral launch follows the advertised home when All was remembered`() = runTest {
		server.handle { record ->
			val picked = record.request.url.query == "scope=hand-picked"
			Stub.json(200, """
				{"class":["collection","articles"],"entities":[],"links":[{"rel":["home"],"href":"/queue?scope=hand-picked"}],
				"properties":{"readlists":[{"rel":"current","label":"All","href":"/queue"}],
				"browseReadlists":[{"rel":"${if (picked) "current" else "readlist"}","label":"Hand Picked","href":"/queue?scope=hand-picked","description":"All your manual saves are added here"},
				{"rel":"${if (picked) "readlist" else "current"}","label":"All","href":"/queue"}]}}
			""".trimIndent())
		}
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue") }
		val model = viewModel(lastViewed = lastViewed)
		model.loadIfNeeded()
		model.loadIfNeeded()
		assertEquals(listOf(null, "scope=hand-picked"), server.records.map { it.request.url.query })
		assertEquals("Hand Picked", model.state.value.currentReadlistLabel)
		assertEquals("All your manual saves are added here", model.state.value.currentReadlistDescription)
		assertNull(model.state.value.sharedArticlesDrop)
	}

	@Test
	fun `shows the hint of the readlist on screen and clears it on a readlist without one`() = runTest {
		server.handle { record ->
			val picked = record.request.url.query == "scope=hand-picked"
			val hint = if (picked) ""","hint":{"text":"Older saves stay elsewhere.","link":{"label":"Open it","href":"/queue"}}""" else ""
			Stub.json(200, """
				{"class":["collection","articles"],"entities":[],"properties":{
				"readlists":[{"rel":"${if (picked) "current" else "readlist"}","label":"Hand Picked","href":"/queue?scope=hand-picked"},
				{"rel":"${if (picked) "readlist" else "current"}","label":"All","href":"/queue"}]$hint}}
			""".trimIndent())
		}
		val model = viewModel(lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?scope=hand-picked") })
		model.loadIfNeeded()
		val shown = model.state.value.readlistHint

		model.select(identity = "/queue", href = "/queue")

		assertEquals(
			listOf(ReadlistHintContent(text = "Older saves stay elsewhere.", linkLabel = "Open it", url = "${server.baseUrl}/queue"), null),
			listOf(shown, model.state.value.readlistHint),
		)
	}

	private fun destinationsHandler(): (RecordingServer.Record) -> Stub = { record ->
		val all = """"integrations":{"label":"Connectors","href":"/newsletters?platform=android"},"createReadlist":{"label":"Create a readlist","href":"/newsletters?platform=android#create-readlist"}"""
		val work = """"integrations":{"label":"Work connectors","href":"/newsletters?platform=android"},"preferences":{"label":"Preferences","href":"/queue/queues/work/preferences?platform=android"}"""
		val readlists = if (record.request.url.query == "queue=work") {
			"""{"rel":"readlist","label":"All","href":"/queue"},{"rel":"current","label":"Work","href":"/queue?queue=work",$work}"""
		} else {
			"""{"rel":"current","label":"All","href":"/queue",$all},{"rel":"readlist","label":"Work","href":"/queue?queue=work"}"""
		}
		Stub.json(200, """{"class":["collection","articles"],"entities":[],"properties":{"readlists":[$readlists]}}""")
	}

	private val ReadingListViewModel.destinationLabels: List<String>
		get() = state.value.settingsDestinations.map { it.label }

	@Test
	fun `the current readlist's destinations are offered in order`() = runTest {
		server.handle(destinationsHandler())
		val model = viewModel()
		model.loadIfNeeded()

		model.select(identity = "/queue?queue=work", href = "/queue?queue=work")

		assertEquals(
			listOf(
				ReadlistDestination(label = "Preferences", href = "/queue/queues/work/preferences?platform=android"),
				ReadlistDestination(label = "Work connectors", href = "/newsletters?platform=android"),
			),
			model.state.value.settingsDestinations,
		)
	}

	@Test
	fun `a destination on a readlist that is not on screen is not offered`() = runTest {
		server.handle {
			Stub.json(
				200,
				"""
				{"class":["collection","articles"],"entities":[],"properties":{"readlists":[
				{"rel":"readlist","label":"Work","href":"/queue?queue=work","preferences":{"label":"Preferences","href":"/queue/queues/work/preferences"}},
				{"rel":"current","label":"All","href":"/queue","integrations":{"label":"Connectors","href":"/newsletters"}}]}}
				""".trimIndent(),
			)
		}
		val model = viewModel()

		model.loadIfNeeded()

		assertEquals(listOf("Connectors"), model.destinationLabels)
	}

	@Test
	fun `changing readlist hides the destinations until the new page arrives`() = runTest {
		val gate = Gate()
		val answer = destinationsHandler()
		server.handle { record ->
			if (record.request.url.query == "queue=work") gate.holding(answer(record)) else answer(record)
		}
		val model = viewModel(ioDispatcher = Dispatchers.IO)
		model.loadIfNeeded()

		val switching = launch { model.select(identity = "/queue?queue=work", href = "/queue?queue=work") }
		runCurrent()
		awaitArrival(gate)
		val whileLoading = model.destinationLabels
		gate.release()
		switching.join()

		assertEquals(
			listOf(emptyList(), listOf("Preferences", "Work connectors")),
			listOf(whileLoading, model.destinationLabels),
		)
	}

	@Test
	fun `a stored copy offers no destinations`() = runTest {
		server.handle(destinationsHandler())
		val directory = folder.newFolder()
		val live = viewModel(snapshot = store(directory))
		live.loadIfNeeded()
		val offline = viewModel(snapshot = store(directory), network = OfflineSwitch().apply { down = true })

		offline.loadIfNeeded()

		assertEquals(
			listOf("All" to listOf("Connectors", "Create a readlist"), "All" to emptyList()),
			listOf(live, offline).map { it.state.value.currentReadlistLabel to it.destinationLabels },
		)
	}

	@Test
	fun `shows no hint when its link cannot be resolved`() = runTest {
		server.handle {
			Stub.json(200, """
				{"class":["collection","articles"],"entities":[],"properties":{
				"readlists":[{"rel":"current","label":"Hand Picked","href":"/queue?scope=hand-picked"},
				{"rel":"readlist","label":"All","href":"/queue"}],
				"hint":{"text":"Older saves stay elsewhere.","link":{"label":"Open it","href":"mailto:help@example.com"}}}}
			""".trimIndent())
		}
		val model = viewModel(lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?scope=hand-picked") })
		model.loadIfNeeded()

		assertEquals("Hand Picked", model.state.value.currentReadlistLabel)
		assertNull(model.state.value.readlistHint)
	}

	@Test
	fun `an older server without Home uses the remembered readlist after discovery`() = runTest {
		server.handle(readlistedHandler())
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?queue=work") }
		val viewModel = viewModel(lastViewed = lastViewed)

		viewModel.loadIfNeeded()

		assertEquals("the remembered readlist follows entry discovery", "queue=work", server.records.last().request.url.query)
		assertEquals("one Home discovery precedes selection", 1, server.records("/").size)
		assertEquals(listOf("w1"), viewModel.articleIds)
		assertEquals("/queue?queue=work", viewModel.state.value.selectedReadlistHref)
	}

	@Test
	fun `a remembered readlist that fails falls back to entry-point discovery`() = runTest {
		server.handle { record ->
			when {
				record.path == "/queue" && record.request.url.query == "queue=deleted" -> Stub.json(404, "{}")
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" -> Stub.json(
					200,
					Fixtures.collection(
						listOf(Fixtures.article("a1")),
						tabsJson = Fixtures.tabs(queue = "/queue"),
						readlistsJson = Fixtures.readlists(current = "/queue"),
					),
				)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(
			lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?queue=deleted") },
		)

		viewModel.loadIfNeeded()

		assertEquals("the failed remembered read falls back to the entry point", listOf("a1"), viewModel.articleIds)
		assertEquals("/queue", viewModel.state.value.selectedReadlistHref)
	}

	@Test
	fun `a remembered readlist that fails on both reads keeps the stored href`() = runTest {
		server.handle { record ->
			when {
				record.path == "/queue" && record.request.url.query == "queue=deleted" -> Stub.json(404, "{}")
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" -> Stub.json(500, "{}")
				else -> Stub.json(404, "{}")
			}
		}
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?queue=deleted") }
		val viewModel = viewModel(lastViewed = lastViewed)

		viewModel.loadIfNeeded()

		assertEquals("the last stored successful choice survives a failed load", "/queue?queue=deleted", lastViewed.href)
		assertNotNull("the fallback failure surfaces", viewModel.state.value.errorText)
	}

	@Test
	fun `a remembered readlist auth failure signs out with no fallback`() = runTest {
		var expiries = 0
		server.handle { record ->
			when (record.path) {
				"/", "/queue" -> Stub.json(401, Fixtures.sirenError(code = "invalid-token", message = "expired"))
				"/oauth/token" -> Stub.json(400, """{"error":"invalid_grant"}""")
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(
			lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?queue=work") },
			onSessionExpired = { expiries += 1 },
		)

		viewModel.loadIfNeeded()

		assertEquals("an auth failure funnels into the existing sign-out", 1, expiries)
		assertEquals("entry-point discovery is attempted once", 1, server.records("/").size)
	}

	@Test
	fun `cancelling a remembered-readlist reopen unwinds without an error banner`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when {
				record.path == "/queue" && record.request.url.query == "queue=work" ->
					gate.holding(
						Stub.json(
							200,
							Fixtures.collection(
								listOf(Fixtures.article("w1")),
								tabsJson = Fixtures.tabs(queue = "/queue?queue=work"),
								readlistsJson = Fixtures.readlists(current = "/queue?queue=work"),
							),
						),
					)
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" -> Stub.json(
					200,
					Fixtures.collection(
						listOf(Fixtures.article("a1")),
						tabsJson = Fixtures.tabs(queue = "/queue"),
						readlistsJson = Fixtures.readlists(current = "/queue"),
					),
				)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(
			lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?queue=work") },
			ioDispatcher = Dispatchers.IO,
		)

		val screenScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val job = screenScope.launch { viewModel.loadIfNeeded() }
		awaitArrival(gate)
		assertTrue("precondition: the remembered-readlist reopen is on the wire", viewModel.state.value.isLoading)

		screenScope.cancel()
		gate.release()
		job.join()

		assertTrue("the disposed screen's remembered-readlist reopen is cancelled", job.isCancelled)
		assertNull("a cancelled reopen is unwound, never turned into a banner", viewModel.state.value.errorText)
		assertTrue(viewModel.state.value.messages.isEmpty())
		assertFalse("the read's finally clears the loading state even when it is cancelled", viewModel.state.value.isLoading)
		assertEquals(
			"a cancelled reopen keeps the remembered selection rather than clearing it to chase the entry point",
			"/queue?queue=work",
			viewModel.state.value.selectedReadlistHref,
		)
		assertEquals("a cancelled reopen does not repeat entry-point discovery", 1, server.records("/").size)
		assertEquals("a cancelled reopen applies nothing", emptyList<String>(), viewModel.articleIds)
	}

	@Test
	fun `a fresh load without current metadata does not fabricate a remembered readlist`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(
					200,
					Fixtures.collection(
						listOf(Fixtures.article("a1")),
						readlistsJson = """
							{ "label": "All", "rel": "readlist", "href": "/queue" },
							{ "label": "Work", "rel": "readlist", "href": "/queue?queue=work" }
						""",
					),
				)
				else -> Stub.json(404, "{}")
			}
		}
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage())
		val viewModel = viewModel(lastViewed = lastViewed)

		viewModel.loadIfNeeded()

		assertNull("no current readlist means none is named", viewModel.state.value.selectedReadlistHref)
		assertNull("and none is remembered", lastViewed.href)
		assertNull(viewModel.state.value.currentReadlistLabel)
	}

	@Test
	fun `a server-confirmed different current readlist supersedes the stale stored selection`() = runTest {
		// The server answers a no-longer-owned readlist href with the mainline
		// collection, which names "All" as current.
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" -> Stub.json(
					200,
					Fixtures.collection(
						listOf(Fixtures.article("a1")),
						tabsJson = Fixtures.tabs(queue = "/queue"),
						readlistsJson = Fixtures.readlists(current = "/queue"),
					),
				)
				else -> Stub.json(404, "{}")
			}
		}
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?queue=deleted") }
		val viewModel = viewModel(lastViewed = lastViewed)

		viewModel.loadIfNeeded()

		assertEquals("the subtitle names what landed, not what was asked for", "All", viewModel.state.value.currentReadlistLabel)
		assertEquals("/queue", viewModel.state.value.selectedReadlistHref)
		assertEquals("the stale stored selection is superseded", "/queue", lastViewed.href)
	}

	@Test
	fun `a held load from the readlist just left cannot repaint the one switched back to`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.request.url.query == "queue=work" ->
					gate.holding(
						Stub.json(
							200,
							Fixtures.collection(
								listOf(Fixtures.article("w1")),
								tabsJson = Fixtures.tabs(queue = "/queue?queue=work"),
								readlistsJson = Fixtures.readlists(current = "/queue?queue=work"),
							),
						),
					)
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("a1")),
							tabsJson = Fixtures.tabs(queue = "/queue"),
							readlistsJson = Fixtures.readlists(current = "/queue"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		assertEquals(listOf("a1"), viewModel.articleIds)

		val toWork = launch { viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work") }
		awaitArrival(gate)
		viewModel.select(identity = "/queue", href = "/queue")
		assertEquals("the switch back to All lands its own rows", listOf("a1"), viewModel.articleIds)

		gate.release()
		toWork.join()

		assertEquals("the held Work load is dropped, not painted into All", listOf("a1"), viewModel.articleIds)
		assertEquals("/queue", viewModel.state.value.selectedReadlistHref)
	}

	@Test
	fun `a late page from the readlist just left is not appended after a switch`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.page == "2" ->
					gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2")), page = 2)))
				record.path == "/queue" && record.request.url.query == "queue=work" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("w1")),
							tabsJson = Fixtures.tabs(queue = "/queue?queue=work"),
							readlistsJson = Fixtures.readlists(current = "/queue?queue=work"),
						),
					)
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("a1")),
							extraLinks = NEXT_LINK,
							tabsJson = Fixtures.tabs(queue = "/queue"),
							readlistsJson = Fixtures.readlists(current = "/queue"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()

		val more = launch { viewModel.loadMore() }
		awaitArrival(gate)
		viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work")
		assertEquals("the switch replaced the list with the new readlist", listOf("w1"), viewModel.articleIds)

		gate.release()
		more.join()

		assertEquals("the page from the readlist just left is dropped, not stitched onto the new one", listOf("w1"), viewModel.articleIds)
	}

	@Test
	fun `the drop row is hidden when the collection advertises no tab metadata`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(
					200,
					Fixtures.collection(listOf(Fixtures.article("a1")), readlistsJson = Fixtures.readlists(current = "/queue")),
				)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.loadIfNeeded()

		assertTrue("the switcher still shows for multiple readlists", viewModel.state.value.offersReadlistSwitching)
		assertNull(
			"with no advertised tabs there is no landing tab to gate the drop row on",
			viewModel.state.value.sharedArticlesDrop,
		)
	}

	@Test
	fun `a mutation result from the readlist just left is not adopted into the new one`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when {
				record.path == "/queue/a1/status" ->
					gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2")))))
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.request.url.query == "queue=work" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("w1")),
							tabsJson = Fixtures.tabs(queue = "/queue?queue=work"),
							readlistsJson = Fixtures.readlists(current = "/queue?queue=work"),
						),
					)
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("a1")),
							tabsJson = Fixtures.tabs(queue = "/queue"),
							readlistsJson = Fixtures.readlists(current = "/queue"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val toggle = advertisedAction(viewModel.state.value.articles.first(), "update-status")

		val mutation = launch { viewModel.invoke(toggle) }
		awaitArrival(gate)
		viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work")
		assertEquals("the switch replaced the list with the new readlist", listOf("w1"), viewModel.articleIds)

		gate.release()
		mutation.join()

		assertEquals(
			"the mutation's post-action collection belongs to the readlist just left and is not adopted",
			listOf("w1"),
			viewModel.articleIds,
		)
	}

	@Test
	fun `a failed selection can be left for another readlist`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && record.request.url.query == "queue=work" ->
					gate.holding(Stub.json(500, "{}"))
				record.path == "/queue" && record.request.url.query == "queue=later" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("l1")),
							tabsJson = Fixtures.tabs(queue = "/queue?queue=later"),
							readlistsJson = """
								{ "label": "All", "rel": "readlist", "href": "/queue" },
								{ "label": "Later", "rel": "current", "href": "/queue?queue=later" }
							""",
						),
					)
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("a1")),
							tabsJson = Fixtures.tabs(queue = "/queue"),
							readlistsJson = Fixtures.readlists(current = "/queue"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()

		val toWork = launch { viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work") }
		awaitArrival(gate)
		viewModel.select(identity = "/queue?queue=later", href = "/queue?queue=later")
		assertEquals("the reader moved on to another readlist while the first was failing", listOf("l1"), viewModel.articleIds)

		gate.release()
		toWork.join()

		assertEquals("the abandoned failing load neither repaints rows nor surfaces its error", listOf("l1"), viewModel.articleIds)
		assertNull(viewModel.state.value.errorText)
	}

	private fun canonicalReadlistsHandler(): (Record) -> Stub = { record ->
		val url = record.request.url
		val legacySlug = url.queryParameter("queue")
		when {
			record.path == "/" -> Stub.redirect(to = "/queue")
			record.path != "/queue" -> Stub.json(404, "{}")
			legacySlug != null -> Stub.redirect(to = "/queue?readlist=$legacySlug")
			url.queryParameter("readlist") == "broken" -> Stub.json(500, "{}")
			url.queryParameter("readlist") == "work" ->
				Stub.json(200, canonicalCollection(current = "/queue?readlist=work", articleId = "w1"))
			url.queryParameter("readlist") == "orphan" ->
				Stub.json(200, canonicalCollection(current = "/queue?readlist=orphan", articleId = "o1"))
			else -> Stub.json(200, canonicalCollection(current = "/queue", articleId = "a1"))
		}
	}

	private fun canonicalCollection(current: String, articleId: String): String {
		fun rel(href: String) = if (href == current) "current" else "readlist"
		return Fixtures.collection(
			listOf(Fixtures.article(articleId)),
			tabsJson = Fixtures.tabs(queue = current),
			readlistsJson = """
				{ "label": "All", "rel": "${rel("/queue")}", "href": "/queue" },
				{ "label": "Work", "rel": "${rel("/queue?readlist=work")}", "href": "/queue?readlist=work" }
			""",
		)
	}

	private fun legacyFollows(slug: String): Int =
		server.records("/queue").count { it.request.url.queryParameter("queue") == slug }

	@Test
	fun `a persisted share target redirected to an advertised readlist is matched and rewritten`() = runTest {
		server.handle(canonicalReadlistsHandler())
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage()).apply { record(setOf("/queue?queue=work")) }
		val viewModel = viewModel(shareTarget = shareTarget)

		viewModel.loadIfNeeded()
		viewModel.shareTargetReconciliation?.join()

		assertEquals(
			"the legacy href is rewritten to the advertised one its redirect chain reached",
			setOf("/queue?readlist=work"),
			shareTarget.hrefs,
		)
		assertEquals(setOf("/queue?readlist=work"), viewModel.state.value.shareTargetHrefs)
		assertEquals("Work is badged as a share target", listOf(true, true), viewModel.state.value.readlistMenu.map { it.isShareTarget })

		viewModel.refresh()
		viewModel.shareTargetReconciliation?.join()

		assertEquals("the rewritten href is advertised, so the follow never repeats", 1, legacyFollows("work"))
	}

	@Test
	fun `the list is shown and stops loading before a stale share target is followed`() = runTest {
		server.handle(canonicalReadlistsHandler())
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage()).apply { record(setOf("/queue?queue=work")) }
		val viewModel = viewModel(shareTarget = shareTarget)

		viewModel.loadIfNeeded()

		assertEquals(listOf("a1"), viewModel.articleIds)
		assertFalse("the load is over once the page applies", viewModel.state.value.isLoading)
		assertEquals("the follow has not held the load back", 0, legacyFollows("work"))

		viewModel.shareTargetReconciliation?.join()

		assertEquals(1, legacyFollows("work"))
		assertEquals(setOf("/queue?readlist=work"), shareTarget.hrefs)
	}

	@Test
	fun `a persisted share target the server answers with the default readlist is dropped`() = runTest {
		server.handle(canonicalReadlistsHandler())
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
			.apply { record(setOf("/queue?queue=gone", "/queue?readlist=work")) }
		val viewModel = viewModel(shareTarget = shareTarget)

		viewModel.loadIfNeeded()
		viewModel.shareTargetReconciliation?.join()

		assertEquals("the entry for the unknown readlist is dropped", setOf("/queue?readlist=work"), shareTarget.hrefs)
		assertTrue("the reader's answer stays decided", shareTarget.isDecided)
		assertEquals(setOf("/queue?readlist=work"), viewModel.state.value.shareTargetHrefs)
	}

	@Test
	fun `nothing is followed when every persisted share target is advertised`() = runTest {
		server.handle(canonicalReadlistsHandler())
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage()).apply { record(setOf("/queue?readlist=work")) }
		val viewModel = viewModel(shareTarget = shareTarget)

		viewModel.loadIfNeeded()
		viewModel.shareTargetReconciliation?.join()

		assertEquals("only the mainline collection is read", listOf<String?>(null), server.records("/queue").map { it.request.url.query })
		assertEquals(setOf("/queue?readlist=work"), shareTarget.hrefs)
	}

	@Test
	fun `a persisted share target that loads but matches no advertised readlist is dropped`() = runTest {
		server.handle(canonicalReadlistsHandler())
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage())
			.apply { record(setOf("/queue?readlist=orphan", "/queue?readlist=work")) }
		val viewModel = viewModel(shareTarget = shareTarget)

		viewModel.loadIfNeeded()
		viewModel.shareTargetReconciliation?.join()

		assertEquals("the entry no advertised readlist claims is dropped", setOf("/queue?readlist=work"), shareTarget.hrefs)

		viewModel.refresh()
		viewModel.shareTargetReconciliation?.join()

		assertEquals(
			"so it is not followed again",
			1,
			server.records("/queue").count { it.request.url.queryParameter("readlist") == "orphan" },
		)
	}

	@Test
	fun `a share target the reader removes while its follow is in flight stays removed`() = runTest {
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage()).apply { record(setOf("/queue?queue=work")) }
		val canonical = canonicalReadlistsHandler()
		server.handle { record ->
			if (record.request.url.queryParameter("queue") == "work") shareTarget.remove("/queue?queue=work")
			canonical(record)
		}
		val viewModel = viewModel(shareTarget = shareTarget)

		viewModel.loadIfNeeded()
		viewModel.shareTargetReconciliation?.join()

		assertEquals(1, legacyFollows("work"))
		assertEquals("the follow does not bring back a tick the reader cleared", emptySet<String>(), shareTarget.hrefs)
	}

	@Test
	fun `a persisted share target whose follow fails is kept and surfaces no error`() = runTest {
		server.handle(canonicalReadlistsHandler())
		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage()).apply { record(setOf("/queue?readlist=broken")) }
		val viewModel = viewModel(shareTarget = shareTarget)

		viewModel.loadIfNeeded()
		viewModel.shareTargetReconciliation?.join()

		assertEquals("a failed follow leaves the entry for a later load", setOf("/queue?readlist=broken"), shareTarget.hrefs)
		assertNull(viewModel.state.value.errorText)
		assertEquals(listOf("a1"), viewModel.articleIds)
	}

	// endregion

	private val readTabLanding = "/queue?landing=after-toggle"
	private val readTabLandingQuery = "landing=after-toggle"

	private fun tabbedReadlistHandler(
		readTabExtraLinks: String = "",
		readTabAfterStatusPost: List<String>? = null,
	): (Record) -> Stub {
		val unreadTab = Fixtures.collection(
			listOf(Fixtures.article("u1"), Fixtures.article("u2")),
			total = 2,
			tabsJson = Fixtures.statusTabs(current = "unread"),
		)
		val readEntities = listOf(Fixtures.readArticle("r1"))
		var statusPosted = false
		return { record ->
			val query = record.request.url.query
			when {
				record.path.endsWith("/status") -> {
					statusPosted = true
					Stub.redirect(to = if (query?.contains("status=read") == true) readTabLanding else "/queue")
				}
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" &&
					(query?.contains("status=read") == true || query?.contains(readTabLandingQuery) == true) -> {
					val entities = if (statusPosted) (readTabAfterStatusPost ?: readEntities) else readEntities
					Stub.json(
						200,
						Fixtures.collection(
							entities,
							extraLinks = readTabExtraLinks,
							total = entities.size,
							tabsJson = Fixtures.statusTabs(current = "read"),
						),
					)
				}
				record.path == "/queue" -> Stub.json(200, unreadTab)
				else -> Stub.json(404, "{}")
			}
		}
	}

	@Test
	fun `refresh exposes the server's tabs and selects the current one`() = runTest {
		server.handle(tabbedReadlistHandler())
		val viewModel = viewModel()
		assertEquals("no tabs before a collection has loaded", emptyList<String>(), viewModel.tabLabels)
		assertNull(viewModel.selectedTabHref)

		viewModel.refresh()

		assertEquals("the tab set and labels are the server's, verbatim", listOf("To Read", "Read"), viewModel.tabLabels)
		assertEquals(
			"the entry point's collection decides the initial selection",
			"/queue?status=unread",
			viewModel.selectedTabHref,
		)
		assertEquals(
			"the selection is the current tab's identity, so a strip keyed on tab ids highlights it",
			viewModel.state.value.tabs.first { it.isCurrent }.id,
			viewModel.selectedTabHref,
		)
	}

	@Test
	fun `a collection without tabs still lists its articles and shows no tab strip`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.redirect(to = "/queue")
				"/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"))))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()

		assertEquals(listOf("a1"), viewModel.articleIds)
		assertEquals("a collection without tabs hides the strip", emptyList<String>(), viewModel.tabLabels)
		assertNull(viewModel.selectedTabHref)
	}

	@Test
	fun `selecting a tab follows its href and replaces the list and its pagination`() = runTest {
		server.handle(tabbedReadlistHandler(readTabExtraLinks = READ_NEXT))
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("u1", "u2"), viewModel.articleIds)
		assertFalse("precondition: the To Read tab fits on one page", viewModel.state.value.hasMore)

		viewModel.selectTab("/queue?status=read")

		val tabRequest = server.records.last().request.url
		assertEquals("/queue", tabRequest.encodedPath)
		assertEquals(
			"the tab's server-built href is followed as-is; the client builds no status query",
			"status=read",
			tabRequest.query,
		)
		assertEquals("the tab's collection replaces the list", listOf("r1"), viewModel.articleIds)
		assertTrue("pagination state is the new tab's: it advertises a next page", viewModel.state.value.hasMore)
		assertEquals("the selection follows the response's current tab", "/queue?status=read", viewModel.selectedTabHref)

		viewModel.loadMore()

		assertEquals(
			"load-more follows the new tab's next link, not the old tab's",
			"status=read&page=2",
			server.records.last().request.url.query,
		)
	}

	@Test
	fun `re-selecting the tab already shown issues no request`() = runTest {
		server.handle(tabbedReadlistHandler())
		val viewModel = viewModel()
		viewModel.refresh()
		val requestsAfterLoad = server.records.size

		viewModel.selectTab("/queue?status=unread")

		assertEquals("re-selecting the tab already shown issues no request", requestsAfterLoad, server.records.size)
		assertEquals("and leaves the list in place", listOf("u1", "u2"), viewModel.articleIds)
	}

	@Test
	fun `a paginated append keeps the first-page tabs and selection`() = runTest {
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query?.contains("page=2") == true ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u3")), page = 2))
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("u1"), Fixtures.article("u2")),
							extraLinks = UNREAD_NEXT,
							total = 3,
							tabsJson = Fixtures.statusTabs(current = "unread"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals(listOf("To Read", "Read"), viewModel.tabLabels)

		viewModel.loadMore()

		assertEquals(listOf("u1", "u2", "u3"), viewModel.articleIds)
		assertEquals(
			"a paginated page that advertises no tabs leaves the first-page strip in place",
			listOf("To Read", "Read"),
			viewModel.tabLabels,
		)
		assertEquals("and the selection is untouched by the append", "/queue?status=unread", viewModel.selectedTabHref)
	}

	@Test
	fun `invoking update-status on the Read tab stays on the Read tab`() = runTest {
		server.handle(tabbedReadlistHandler(readTabAfterStatusPost = listOf(Fixtures.readArticle("r2"))))
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.selectTab("/queue?status=read")
		assertEquals(listOf("r1"), viewModel.articleIds)

		val target = viewModel.state.value.articles[0]
		viewModel.invoke(advertisedAction(target, "update-status"))

		assertEquals(
			"the collection the mutation redirected to is adopted — the Read tab's, not the entry point's",
			listOf("r2"),
			viewModel.articleIds,
		)
		assertEquals(
			"the selection follows the adopted collection's current tab, so the app stays on Read",
			"/queue?status=read",
			viewModel.selectedTabHref,
		)
		assertNull(viewModel.state.value.errorText)
	}

	private suspend fun TestScope.reReadAfterSelectingTheReadTab(
		reconcile: suspend (ReadingListViewModel) -> Unit,
	): Record {
		server.handle(tabbedReadlistHandler())
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.selectTab("/queue?status=read")
		val requestsBefore = server.records.size

		reconcile(viewModel)

		assertEquals("the reconciliation is exactly one re-read", requestsBefore + 1, server.records.size)
		assertEquals("the selection survives the re-read", "/queue?status=read", viewModel.selectedTabHref)
		return server.records.last()
	}

	@Test
	fun `readerStatusChanged re-reads the selected tab`() = runTest {
		val reRead = reReadAfterSelectingTheReadTab { it.readerStatusChanged() }
		assertEquals("/queue", reRead.path)
		assertEquals(
			"the reader's status change re-reads the selected tab, not the entry point",
			"status=read",
			reRead.request.url.query,
		)
	}

	@Test
	fun `handleForeground re-reads the selected tab`() = runTest {
		val reRead = reReadAfterSelectingTheReadTab { it.handleForeground() }
		assertEquals("/queue", reRead.path)
		assertEquals(
			"the foreground converge re-reads the selected tab, not the entry point",
			"status=read",
			reRead.request.url.query,
		)
	}

	@Test
	fun `a web sheet dismissal re-reads the selected tab`() = runTest {
		val reRead = reReadAfterSelectingTheReadTab { it.handleWebSheetDismissal() }
		assertEquals("/queue", reRead.path)
		assertEquals(
			"the dismissal probe re-reads the selected tab, not the entry point",
			"status=read",
			reRead.request.url.query,
		)
	}

	@Test
	fun `the selection is kept when a followed collection carries no current tab`() = runTest {
		val uncurrent = """
			{ "label": "To Read", "rel": "tab", "href": "/queue?status=unread" },
			{ "label": "Read", "rel": "tab", "href": "/queue?status=read" }
		"""
		val unfiltered = Fixtures.collection(listOf(Fixtures.article("any")), tabsJson = uncurrent)
		val tabbed = tabbedReadlistHandler()
		server.handle { record ->
			when {
				record.path == "/queue/purge" -> Stub.redirect(to = "/queue?all")
				record.path == "/queue" && record.request.url.query == "all" -> Stub.json(200, unfiltered)
				else -> tabbed(record)
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.selectTab("/queue?status=read")

		viewModel.invoke(purgeAction)

		assertEquals("the followed collection is still adopted", listOf("any"), viewModel.articleIds)
		assertEquals(
			"and its tabs are shown as the server sent them",
			listOf(false, false),
			viewModel.state.value.tabs.map { it.isCurrent },
		)
		assertEquals(
			"with no current tab in the response, the selection the user made is kept",
			"/queue?status=read",
			viewModel.selectedTabHref,
		)
	}

	@Test
	fun `a tab whose load failed after a deep scroll still reconciles on the next read`() = runTest {
		val readTabDown = AtomicBoolean(true)
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query?.contains("page=2") == true ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u3")), page = 2, tabsJson = Fixtures.statusTabs("unread")))
				record.path == "/queue" && query?.contains("status=read") == true ->
					if (readTabDown.get()) {
						Stub.json(500, "{}")
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.readArticle("r1")), tabsJson = Fixtures.statusTabs("read")))
					}
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("u1"), Fixtures.article("u2")),
							extraLinks = UNREAD_NEXT,
							total = 3,
							tabsJson = Fixtures.statusTabs("unread"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages of To Read are loaded", listOf("u1", "u2", "u3"), viewModel.articleIds)

		viewModel.selectTab("/queue?status=read")
		assertNotNull("precondition: the Read tab's load failed", viewModel.state.value.errorText)
		assertTrue("a failed tab load leaves that tab with no rows", viewModel.state.value.articles.isEmpty())

		readTabDown.set(false)
		viewModel.handleForeground()

		assertEquals(
			"an empty tab is a fresh single page, so the foreground re-read reconciles it rather than holding a scroll position it no longer has",
			listOf("r1"),
			viewModel.articleIds,
		)
		assertEquals("/queue?status=read", viewModel.selectedTabHref)
	}

	@Test
	fun `invoking update-status on a deep-scrolled Read tab adopts the Read tab to the depth held`() = runTest {
		val toggled = AtomicBoolean(false)
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path.endsWith("/status") -> {
					toggled.set(true)
					Stub.redirect(to = readTabLanding)
				}
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query?.contains("page=2") == true ->
					Stub.json(
						200,
						Fixtures.collection(
							if (toggled.get()) {
								listOf(Fixtures.readArticle("r4"), Fixtures.readArticle("w1"))
							} else {
								listOf(Fixtures.readArticle("r3"), Fixtures.readArticle("r4"))
							},
							page = 2,
							tabsJson = Fixtures.statusTabs("read"),
						),
					)
				record.path == "/queue" &&
					(query?.contains("status=read") == true || query?.contains(readTabLandingQuery) == true) ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.readArticle("r1"), Fixtures.readArticle("r2")),
							extraLinks = READ_NEXT,
							total = 4,
							tabsJson = Fixtures.statusTabs("read"),
						),
					)
				record.path == "/queue" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u1")), tabsJson = Fixtures.statusTabs("unread")))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.selectTab("/queue?status=read")
		viewModel.loadMore()
		assertEquals("precondition: two pages of the Read tab are loaded", listOf("r1", "r2", "r3", "r4"), viewModel.articleIds)

		val target = viewModel.state.value.articles[2]
		viewModel.invoke(advertisedAction(target, "update-status"))

		assertEquals(
			"a toggle to unread leaves the Read tab: it is re-followed to the depth held, no longer lists the acted row, " +
				"and shows a change (w1) only the fresh second page carried",
			listOf("r1", "r2", "r4", "w1"),
			viewModel.articleIds,
		)
		assertEquals("the app stays on the tab it acted from", "/queue?status=read", viewModel.selectedTabHref)
		assertNull(viewModel.state.value.errorText)
	}

	@Test
	fun `a loadMore in flight when the tab changes never lands under the new tab`() = runTest {
		val gate = Gate()
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query?.contains("page=2") == true ->
					gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u3"), Fixtures.article("u4")), page = 2, tabsJson = Fixtures.statusTabs("unread"))))
				record.path == "/queue" && query?.contains("status=read") == true ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.readArticle("r1")), tabsJson = Fixtures.statusTabs("read")))
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("u1"), Fixtures.article("u2")),
							extraLinks = UNREAD_NEXT,
							total = 4,
							tabsJson = Fixtures.statusTabs("unread"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		assertEquals(listOf("u1", "u2"), viewModel.articleIds)

		val more = launch { viewModel.loadMore() }
		awaitArrival(gate)
		viewModel.selectTab("/queue?status=read")
		assertEquals("precondition: the Read tab is shown while the To Read page is in flight", listOf("r1"), viewModel.articleIds)

		gate.release()
		more.join()

		assertEquals(
			"the To Read page that landed late is discarded, not appended under the Read tab",
			listOf("r1"),
			viewModel.articleIds,
		)
		assertFalse("the discarded page's next link is not adopted either", viewModel.state.value.hasMore)
		assertEquals("/queue?status=read", viewModel.selectedTabHref)
	}

	@Test
	fun `a first-page read in flight when the tab changes does not snap the selection back`() = runTest {
		val gate = Gate()
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query?.contains("status=read") == true ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.readArticle("r1")), tabsJson = Fixtures.statusTabs("read")))
				record.path == "/queue" && query == "status=unread" ->
					gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u1"), Fixtures.article("u2")), total = 2, tabsJson = Fixtures.statusTabs("unread"))))
				record.path == "/queue" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u1"), Fixtures.article("u2")), total = 2, tabsJson = Fixtures.statusTabs("unread")))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		assertEquals(listOf("u1", "u2"), viewModel.articleIds)

		val foreground = launch { viewModel.handleForeground() }
		awaitArrival(gate)
		viewModel.selectTab("/queue?status=read")

		gate.release()
		foreground.join()

		assertEquals("the late To Read collection is discarded", listOf("r1"), viewModel.articleIds)
		assertEquals(
			"the selection the user made is not overridden by a superseded read",
			"/queue?status=read",
			viewModel.selectedTabHref,
		)
		assertFalse("the superseded read leaves the loading state to the load that replaced it", viewModel.state.value.isLoading)
	}

	@Test
	fun `a mutation in flight when the tab changes does not adopt the old tab's collection`() = runTest {
		val gate = Gate()
		val statusPosted = AtomicBoolean(false)
		val unreadTab = Fixtures.collection(
			listOf(Fixtures.article("u1"), Fixtures.article("u2")),
			total = 2,
			tabsJson = Fixtures.statusTabs(current = "unread"),
		)
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path.endsWith("/status") -> {
					statusPosted.set(true)
					Stub.redirect(to = "/queue")
				}
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query?.contains("status=read") == true ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.readArticle("r1")), tabsJson = Fixtures.statusTabs("read")))
				record.path == "/queue" && query == null && statusPosted.get() -> gate.holding(Stub.json(200, unreadTab))
				record.path == "/queue" -> Stub.json(200, unreadTab)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		val toggle = advertisedAction(viewModel.state.value.articles[0], "update-status")

		val marked = launch { viewModel.invoke(toggle) }
		awaitArrival(gate)
		viewModel.selectTab("/queue?status=read")

		gate.release()
		marked.join()

		assertEquals(
			"the collection the mutation redirected to belongs to the tab the user left, so it is not adopted",
			listOf("r1"),
			viewModel.articleIds,
		)
		assertEquals("/queue?status=read", viewModel.selectedTabHref)
	}

	@Test
	fun `a stale page load never blocks the new tab's own page load`() = runTest {
		val gate = Gate()
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query == "status=unread&page=2" ->
					gate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u3")), page = 2, tabsJson = Fixtures.statusTabs("unread"))))
				record.path == "/queue" && query == "status=read&page=2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.readArticle("r2")), page = 2, tabsJson = Fixtures.statusTabs("read")))
				record.path == "/queue" && query?.contains("status=read") == true ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.readArticle("r1")), extraLinks = READ_NEXT, total = 2, tabsJson = Fixtures.statusTabs("read")))
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("u1"), Fixtures.article("u2")),
							extraLinks = UNREAD_NEXT,
							total = 3,
							tabsJson = Fixtures.statusTabs("unread"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		assertEquals(listOf("u1", "u2"), viewModel.articleIds)

		val stale = launch { viewModel.loadMore() }
		awaitArrival(gate)
		viewModel.selectTab("/queue?status=read")
		assertEquals("precondition: the Read tab is shown while the To Read page is still in flight", listOf("r1"), viewModel.articleIds)
		viewModel.loadMore()

		gate.release()
		stale.join()

		assertEquals(
			"the Read tab's own next page loads: a superseded page request neither blocks it nor lands under it",
			listOf("r1", "r2"),
			viewModel.articleIds,
		)
		assertFalse(viewModel.state.value.hasMore)
	}

	private suspend fun TestScope.adoptionReFollowInterruptedByATabChange(hopAnswer: Stub): ReadingListViewModel {
		val gate = Gate()
		val statusPosted = AtomicBoolean(false)
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path.endsWith("/status") -> {
					statusPosted.set(true)
					Stub.redirect(to = "/queue?status=unread")
				}
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query?.contains("page=2") == true && statusPosted.get() -> gate.holding(hopAnswer)
				record.path == "/queue" && query?.contains("page=2") == true ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u3")), page = 2, tabsJson = Fixtures.statusTabs("unread")))
				record.path == "/queue" && query?.contains("status=read") == true ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.readArticle("r1")), tabsJson = Fixtures.statusTabs("read")))
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("u1"), Fixtures.article("u2")),
							extraLinks = UNREAD_NEXT,
							total = 3,
							tabsJson = Fixtures.statusTabs("unread"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages of To Read are loaded", listOf("u1", "u2", "u3"), viewModel.articleIds)
		val toggle = advertisedAction(viewModel.state.value.articles[0], "update-status")

		val marked = launch { viewModel.invoke(toggle) }
		awaitArrival(gate)
		viewModel.selectTab("/queue?status=read")

		gate.release()
		marked.join()
		return viewModel
	}

	@Test
	fun `an adoption re-follow in flight when the tab changes never lands under the new tab`() = runTest {
		val viewModel = adoptionReFollowInterruptedByATabChange(
			hopAnswer = Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u3")), page = 2, tabsJson = Fixtures.statusTabs("unread"))),
		)

		assertEquals(
			"the re-followed To Read pages belong to the tab the user left, so none lands under Read",
			listOf("r1"),
			viewModel.articleIds,
		)
		assertEquals("/queue?status=read", viewModel.selectedTabHref)
	}

	@Test
	fun `an adoption re-follow that fails after the tab changed lands nothing under the new tab`() = runTest {
		val viewModel = adoptionReFollowInterruptedByATabChange(
			hopAnswer = Stub.json(500, Fixtures.sirenError(code = "boom", message = "nope")),
		)

		assertEquals(
			"a hop that fails after the user moved on lands neither the old tab's rows nor its error under Read",
			listOf("r1"),
			viewModel.articleIds,
		)
		assertNull(viewModel.state.value.errorText)
		assertEquals("/queue?status=read", viewModel.selectedTabHref)
	}

	@Test
	fun `a read in flight when the tab changes leaves the loading state to the new tab's load`() = runTest {
		val hopGate = Gate()
		val readTabGate = Gate()
		val page2Reads = AtomicInteger()
		server.handle { record ->
			val query = record.request.url.query
			when {
				record.path == "/" -> Stub.redirect(to = "/queue")
				record.path == "/queue" && query?.contains("page=2") == true -> {
					val page2 = Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u3")), page = 2, tabsJson = Fixtures.statusTabs("unread")))
					if (page2Reads.incrementAndGet() == 2) hopGate.holding(page2) else page2
				}
				record.path == "/queue" && query?.contains("status=read") == true ->
					readTabGate.holding(Stub.json(200, Fixtures.collection(listOf(Fixtures.readArticle("r1")), tabsJson = Fixtures.statusTabs("read"))))
				record.path == "/queue" ->
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article("u1"), Fixtures.article("u2")),
							extraLinks = UNREAD_NEXT,
							total = 3,
							tabsJson = Fixtures.statusTabs("unread"),
						),
					)
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		viewModel.loadMore()
		assertEquals("precondition: two pages of To Read are loaded", listOf("u1", "u2", "u3"), viewModel.articleIds)

		val reload = launch { viewModel.readerStatusChanged() }
		awaitArrival(hopGate)
		val selecting = launch { viewModel.selectTab("/queue?status=read") }
		awaitArrival(readTabGate)

		hopGate.release()
		reload.join()
		assertTrue("the superseded re-read leaves loading on for the Read tab's load, still in flight", viewModel.state.value.isLoading)
		assertEquals("the Read tab's page has not landed yet", emptyList<String>(), viewModel.articleIds)

		readTabGate.release()
		selecting.join()

		assertFalse(viewModel.state.value.isLoading)
		assertEquals(listOf("r1"), viewModel.articleIds)
		assertEquals("/queue?status=read", viewModel.selectedTabHref)
	}

	private val Record.poll: String? get() = request.url.queryParameter("poll")

	private fun cardPolls(id: String = "a1"): List<String?> = server.records("/queue/$id/card").map { it.poll }

	private fun pendingRow(
		id: String = "a1",
		poll: Int = 1,
		afterSeconds: Int = 3,
		title: String = "A Title",
		estimateJson: String? = Fixtures.COUNTING_ESTIMATE,
	): String =
		Fixtures.article(
			id,
			title = title,
			processingJson = Fixtures.processing("/queue/$id/card?poll=$poll", afterSeconds, estimateJson),
		)

	private fun TestScope.advanceSeconds(seconds: Long) {
		advanceTimeBy(seconds * 1_000)
		runCurrent()
	}

	private fun oneRowCountingToReady(): (Record) -> Stub = { record ->
		when (record.path) {
			"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow())))
			"/queue/a1/card" ->
				if (record.poll == "1") {
					Stub.json(200, pendingRow(poll = 2))
				} else {
					Stub.json(200, Fixtures.article("a1", title = "Ready"))
				}
			else -> Stub.json(404, "{}")
		}
	}

	@Test
	fun `a pending row is replaced by its polled representation`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow())))
				"/queue/a1/card" -> Stub.json(200, Fixtures.article("a1", title = "Ready"))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		assertEquals("precondition: the row is pending", "Processing", viewModel.state.value.articles[0].processing?.label)

		advanceSeconds(3)

		val row = viewModel.state.value.articles.single()
		assertEquals("Ready", row.title)
		assertNull(row.processing)
		assertNull(viewModel.state.value.processingReceivedAt["a1"])
	}

	@Test
	fun `a round waits the smallest advertised seconds before fetching every pending row`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow("a1", afterSeconds = 9), pendingRow("a2", afterSeconds = 7))))
				"/queue/a1/card" -> Stub.json(200, Fixtures.article("a1"))
				"/queue/a2/card" -> Stub.json(200, Fixtures.article("a2"))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()

		advanceSeconds(6)
		assertTrue("nothing is fetched before the advertised wait", server.records("/queue/a2/card").isEmpty())

		advanceSeconds(1)
		assertEquals(1, server.records("/queue/a1/card").size)
		assertEquals(1, server.records("/queue/a2/card").size)
	}

	@Test
	fun `the loop follows each new href and ends when the server stops advertising one`() = runTest {
		server.handle(oneRowCountingToReady())
		val viewModel = viewModel()
		viewModel.refresh()

		advanceSeconds(3)
		assertEquals(listOf<String?>("1"), cardPolls())
		advanceSeconds(3)
		assertEquals(listOf<String?>("1", "2"), cardPolls())
		advanceSeconds(60)

		assertEquals("a terminal answer ends the polling", listOf<String?>("1", "2"), cardPolls())
		assertEquals(true, viewModel.processingRefresh?.isCompleted)
	}

	@Test
	fun `a re-read restarts the row at the cursor the collection advertises`() = runTest {
		server.handle(oneRowCountingToReady())
		val viewModel = viewModel()
		viewModel.refresh()
		advanceSeconds(3)

		viewModel.refresh()
		advanceSeconds(3)

		assertEquals(listOf<String?>("1", "1"), cardPolls())
	}

	@Test
	fun `a failed poll keeps the row, stops polling it, and leaves its sibling polling`() = runTest {
		val reports = mutableListOf<String>()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow("a1"), pendingRow("a2"))))
				"/queue/a1/card" -> Stub.json(500, "{}")
				"/queue/a2/card" -> if (record.poll == "1") Stub.json(200, pendingRow("a2", poll = 2)) else Stub.json(200, Fixtures.article("a2"))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(reportProcessingRefreshFailure = { reports.add(it) })
		viewModel.refresh()

		advanceSeconds(3)
		advanceSeconds(3)
		advanceSeconds(30)

		assertEquals("the failed href is not retried", listOf<String?>("1"), cardPolls("a1"))
		assertEquals("the sibling keeps polling to its end", listOf<String?>("1", "2"), cardPolls("a2"))
		assertEquals("Processing", viewModel.state.value.articles[0].processing?.label)
		assertNull(viewModel.state.value.articles[1].processing)
		assertEquals("only the error's type name is reported", listOf("Server"), reports)
		assertNull(viewModel.state.value.errorText)
		assertTrue(viewModel.state.value.messages.isEmpty())
	}

	@Test
	fun `a polled entity with another id does not replace the row and stops that row's polling`() = runTest {
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow())))
				"/queue/a1/card" -> Stub.json(200, Fixtures.article("other", title = "Other"))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()

		advanceSeconds(30)

		assertEquals(listOf<String?>("1"), cardPolls())
		assertEquals(listOf("a1"), viewModel.articleIds)
		assertEquals("A Title", viewModel.state.value.articles[0].title)
	}

	@Test
	fun `leaving the foreground cancels the wait and no row is fetched`() = runTest {
		server.handle(oneRowCountingToReady())
		val viewModel = viewModel()
		viewModel.refresh()
		runCurrent()

		viewModel.handleBackground()
		advanceSeconds(60)

		assertTrue(cardPolls().isEmpty())
	}

	@Test
	fun `a collection adopted while in the background starts no polling`() = runTest {
		server.handle(oneRowCountingToReady())
		val viewModel = viewModel()

		viewModel.handleBackground()
		viewModel.refresh()
		advanceSeconds(60)

		assertEquals(listOf("a1"), viewModel.articleIds)
		assertTrue(cardPolls().isEmpty())
	}

	@Test
	fun `leaving the foreground drops an in-flight poll`() = runTest {
		val gate = Gate()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow())))
				"/queue/a1/card" -> gate.holding(Stub.json(200, Fixtures.article("a1", title = "Ready")))
				else -> Stub.json(404, "{}")
			}
		}
		val reports = mutableListOf<String>()
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO, reportProcessingRefreshFailure = { reports.add(it) })
		viewModel.refresh()
		advanceSeconds(3)
		awaitArrival(gate)
		val polling = checkNotNull(viewModel.processingRefresh)

		viewModel.handleBackground()
		gate.release()
		polling.join()

		assertEquals("A Title", viewModel.state.value.articles[0].title)
		assertEquals("a cancelled fetch is not a failure", emptyList<String>(), reports)
	}

	@Test
	fun `returning to the foreground resumes from the row's current href`() = runTest {
		server.handle { record ->
			when {
				record.path == "/" ->
					Stub.json(200, Fixtures.collection(listOf(pendingRow()), extraLinks = NEXT_LINK))
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2")), page = 2))
				record.path == "/queue/a1/card" -> Stub.json(200, pendingRow(poll = 2))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()
		viewModel.refresh()
		viewModel.loadMore()
		advanceSeconds(3)
		assertEquals("precondition: the row advanced to poll=2", listOf<String?>("1"), cardPolls())

		viewModel.handleBackground()
		advanceSeconds(30)
		assertEquals("no poll while away", listOf<String?>("1"), cardPolls())

		viewModel.handleForeground()
		advanceSeconds(3)

		assertEquals(listOf<String?>("1", "2"), cardPolls())
	}

	@Test
	fun `a newer adoption is not clobbered by an in-flight poll`() = runTest {
		val gate = Gate()
		val reads = AtomicInteger()
		server.handle { record ->
			when (record.path) {
				"/" ->
					if (reads.incrementAndGet() == 1) {
						Stub.json(200, Fixtures.collection(listOf(pendingRow())))
					} else {
						Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1", title = "Newer"))))
					}
				"/queue/a1/card" -> gate.holding(Stub.json(200, pendingRow(poll = 2, title = "Stale poll")))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		advanceSeconds(3)
		awaitArrival(gate)
		val polling = checkNotNull(viewModel.processingRefresh)

		viewModel.refresh()
		gate.release()
		polling.join()

		val row = viewModel.state.value.articles.single()
		assertEquals("Newer", row.title)
		assertNull(row.processing)
	}

	@Test
	fun `a tab switch drops an in-flight poll and ends the loop`() = runTest {
		val gate = Gate()
		val reports = mutableListOf<String>()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow())))
				"/queue/a1/card" -> gate.holding(Stub.json(500, "{}"))
				else -> Stub.json(500, "{}")
			}
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO, reportProcessingRefreshFailure = { reports.add(it) })
		viewModel.refresh()
		advanceSeconds(3)
		awaitArrival(gate)
		val polling = checkNotNull(viewModel.processingRefresh)

		viewModel.selectTab("/queue?status=read")
		gate.release()
		polling.join()

		assertTrue(viewModel.articleIds.isEmpty())
		assertTrue(viewModel.state.value.processingReceivedAt.isEmpty())
		assertEquals("the old context's answer is not reported", emptyList<String>(), reports)
		assertEquals(listOf<String?>("1"), cardPolls())
	}

	@Test
	fun `a poll answering 401 with a rejected refresh signs out once and ends the loop`() = runTest {
		val expired = AtomicInteger()
		val reports = mutableListOf<String>()
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow("a1"), pendingRow("a2"))))
				"/oauth/token" -> Stub.json(400, """{"error":"invalid_grant"}""")
				else -> Stub.json(401, "{}")
			}
		}
		val viewModel = viewModel(
			onSessionExpired = { expired.incrementAndGet() },
			reportProcessingRefreshFailure = { reports.add(it) },
		)
		viewModel.refresh()

		advanceSeconds(3)
		checkNotNull(viewModel.processingRefresh).join()
		advanceSeconds(60)

		assertEquals(1, expired.get())
		assertEquals("a sign-out is no row failure", emptyList<String>(), reports)
		assertEquals(listOf<String?>("1"), cardPolls("a1"))
	}

	@Test
	fun `every adoption and every in-place replacement stamps when the estimate was received`() = runTest {
		val start = Instant.parse("2026-08-25T10:00:00Z")
		var current = start
		server.handle { record ->
			when {
				record.path == "/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow()), extraLinks = NEXT_LINK))
				record.path == "/queue" && record.page == "2" ->
					Stub.json(200, Fixtures.collection(listOf(pendingRow("a2")), page = 2))
				record.path == "/queue/a1/card" -> Stub.json(200, pendingRow(poll = 2))
				record.path == "/queue/a2/card" -> Stub.json(200, Fixtures.article("a2"))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(now = { current })
		fun received() = viewModel.state.value.processingReceivedAt

		viewModel.refresh()
		assertEquals(mapOf("a1" to start), received())

		current = start.plusSeconds(10)
		viewModel.refresh()
		assertEquals("a re-read restamps", mapOf("a1" to start.plusSeconds(10)), received())

		current = start.plusSeconds(20)
		viewModel.loadMore()
		assertEquals(
			"an appended page stamps only its own rows",
			mapOf("a1" to start.plusSeconds(10), "a2" to start.plusSeconds(20)),
			received(),
		)

		current = start.plusSeconds(30)
		advanceSeconds(3)
		assertEquals(
			"a polled row restamps, and a row that left processing loses its stamp",
			mapOf("a1" to start.plusSeconds(30)),
			received(),
		)
	}

	@Test
	fun `a polled row still processing without an estimate keeps the count it was showing`() = runTest {
		val start = Instant.parse("2026-08-25T10:00:00Z")
		var current = start
		server.handle { record ->
			when (record.path) {
				"/" -> Stub.json(200, Fixtures.collection(listOf(pendingRow())))
				"/queue/a1/card" -> Stub.json(200, pendingRow(poll = 2, estimateJson = null))
				else -> Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel(now = { current })
		viewModel.refresh()

		current = start.plusSeconds(10)
		advanceSeconds(3)

		val row = viewModel.state.value.articles.single()
		assertEquals("the answer itself is adopted", "/queue/a1/card?poll=2", row.processing?.refreshHref)
		assertEquals(CrawlEstimate.Counting(seconds = 100), row.processing?.estimate)
		assertEquals(mapOf("a1" to start), viewModel.state.value.processingReceivedAt)
	}

	@Test
	fun `a refresh still processing without an estimate keeps the count it was showing`() = runTest {
		val start = Instant.parse("2026-08-25T10:00:00Z")
		var current = start
		var rows = listOf(pendingRow())
		server.handle { record ->
			if (record.path == "/") Stub.json(200, Fixtures.collection(rows)) else Stub.json(404, "{}")
		}
		val viewModel = viewModel(now = { current })
		viewModel.refresh()

		current = start.plusSeconds(10)
		rows = listOf(pendingRow(poll = 4, estimateJson = null))
		viewModel.refresh()

		val row = viewModel.state.value.articles.single()
		assertEquals("/queue/a1/card?poll=4", row.processing?.refreshHref)
		assertEquals(CrawlEstimate.Counting(seconds = 100), row.processing?.estimate)
		assertEquals(mapOf("a1" to start), viewModel.state.value.processingReceivedAt)
	}

	@Test
	fun `a row that never had an estimate is not stamped`() = runTest {
		server.handle { record ->
			if (record.path == "/") {
				Stub.json(200, Fixtures.collection(listOf(pendingRow(estimateJson = null))))
			} else {
				Stub.json(404, "{}")
			}
		}
		val viewModel = viewModel()

		viewModel.refresh()

		assertEquals("precondition: the row is processing", "Processing", viewModel.state.value.articles.single().processing?.label)
		assertEquals(emptyMap<String, Instant>(), viewModel.state.value.processingReceivedAt)
	}

	private val ReadingListViewModel.offlineState: Pair<String?, Boolean>
		get() = state.value.errorText to state.value.isOffline

	private fun TestScope.store(directory: java.io.File, now: () -> Instant = { Instant.EPOCH }): OfflineReadlistSnapshot =
		OfflineReadlistSnapshot(directory, StandardTestDispatcher(testScheduler), now = now, diagnostics = {})

	private fun entryPointHandler(vararg ids: String): (Record) -> Stub = { record ->
		if (record.path == "/") Stub.json(200, Fixtures.collection(ids.map { Fixtures.article(it) })) else Stub.json(404, "{}")
	}

	private val mainTabs = """{ "label": "To Read", "rel": "current", "href": "/queue?status=unread" }"""

	private fun mainReadlistHandler(): (Record) -> Stub = { record ->
		val readlistsJson = """{ "label": "Main", "rel": "current", "href": "/queue?readlist=main" }"""
		when {
			record.path == "/" -> Stub.json(
				200,
				Fixtures.collection(
					emptyList(),
					extraLinks = """, {"rel":["home"],"href":"/queue?readlist=main"}""",
					readlistsJson = Fixtures.readlists(current = "/queue"),
				),
			)
			record.path == "/queue" && record.request.url.queryParameter("readlist") == "main" ->
				Stub.json(200, Fixtures.collection(listOf(Fixtures.article("m1")), tabsJson = mainTabs, readlistsJson = readlistsJson))
			record.path == "/queue" && record.request.url.queryParameter("status") == "unread" ->
				Stub.json(
					200,
					Fixtures.collection(
						listOf("t1", "t2", "t3", "m1").map { Fixtures.article(it) },
						tabsJson = mainTabs,
						readlistsJson = readlistsJson,
					),
				)
			else -> Stub.json(404, "{}")
		}
	}

	@Test
	fun `a refresh that cannot reach the network shows the kept list under the offline sentence`() = runTest {
		server.handle(entryPointHandler("a1", "a2"))
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()

		network.down = true
		viewModel.refresh()

		assertEquals(listOf("a1", "a2"), viewModel.articleIds)
		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER) to true, viewModel.offlineState)
	}

	@Test
	fun `Hand Picked updates after an offline refresh and its advertised removal returns the scoped collection`() = runTest {
		val scope = "/queue?scope=hand-picked"
		val readHref = "/queue/recovered/view?scope=hand-picked"
		val action = """{"name":"remove-from-hand-picked","title":"Remove from Hand Picked","href":"/picks/remove?scope=hand-picked","method":"POST","type":"application/x-www-form-urlencoded","fields":[{"name":"pickGesture","type":"hidden","value":"the original choice"}]}"""
		val recovered = Fixtures.article("recovered")
			.replace("/queue/recovered/view", readHref)
			.replace(""""actions": [""", """"actions": [$action,""")
		var rows = listOf(Fixtures.article("old"))
		server.handle { record ->
			when {
				record.path == "/" -> Stub.redirect(to = scope)
				record.request.url.query != "scope=hand-picked" -> Stub.json(404, "{}")
				record.path == "/picks/remove" -> {
					rows = emptyList()
					Stub.redirect(to = scope)
				}
				else -> Stub.json(200, Fixtures.collection(rows).replace("/queue?page=1", scope))
			}
		}
		val network = OfflineSwitch()
		val model = viewModel(network = network)
		model.refresh()
		network.down = true
		rows = listOf(recovered)
		model.refresh()
		assertEquals(listOf("old"), model.articleIds)
		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER) to true, model.offlineState)

		network.down = false
		model.refresh()
		assertEquals(listOf("recovered"), model.articleIds)
		val row = model.state.value.articles.single()
		model.openReader(row)
		assertEquals("${server.baseUrl}$readHref&platform=android", model.state.value.readerPresentation?.readerUrl)
		model.invoke(checkNotNull(row.rowControls.first { it.token == "remove-from-hand-picked" }.action))
		assertEquals("the original choice", formFields(server.records("/picks/remove").single().body)["pickGesture"])
		assertEquals(emptyList<String>(), model.articleIds)
	}

	@Test
	fun `a kept copy does not bring back the warning it was saved with`() = runTest {
		val warnedReadlist = """
			{
				"class": ["collection", "articles"],
				"properties": { "total": 1, "page": 1, "pageSize": 20, "warning": { "code": "not-saveable", "message": "Cannot save that link." } },
				"entities": [${Fixtures.article("a1")}],
				"links": [{ "rel": ["self"], "href": "/" }, { "rel": ["root"], "href": "/" }],
				"actions": []
			}
		"""
		server.handle { record -> if (record.path == "/") Stub.json(200, warnedReadlist) else Stub.json(404, "{}") }
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		assertEquals("precondition: the live page shows its warning", "Cannot save that link.", viewModel.state.value.warningText)

		network.down = true
		viewModel.refresh()

		assertEquals(listOf("a1"), viewModel.articleIds)
		assertNull(viewModel.state.value.warningText)
	}

	@Test
	fun `an offline launch shows the newest copy of the tab the remembered readlist landed on`() = runTest {
		server.handle(mainReadlistHandler())
		val directory = folder.newFolder()
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?readlist=main") }
		val monday = viewModel(lastViewed = lastViewed, snapshot = store(directory))
		monday.loadIfNeeded()
		monday.handleForeground()

		val network = OfflineSwitch().apply { down = true }
		val wednesday = viewModel(lastViewed = lastViewed, snapshot = store(directory), network = network)
		wednesday.loadIfNeeded()

		assertEquals(listOf("t1", "t2", "t3", "m1"), wednesday.articleIds)
		assertEquals(listOf("/"), network.refused)
	}

	@Test
	fun `confirms Hand Picked as Home from the readlists it browses`() = runTest {
		val handPicked = "/queue?scope=hand-picked"
		var designated = "/queue?queue=work"
		server.handle { record ->
			when (record.path) {
				"/choose-home" -> {
					designated = handPicked
					Stub.redirect(to = handPicked)
				}
				else -> {
					val picked = record.request.url.query == "scope=hand-picked"
					val chooseHome = if (picked && designated != handPicked) """{"name":"set-home-readlist","title":"Set Hand Picked as home","method":"POST","href":"/choose-home"}""" else ""
					Stub.json(200, """
						{"class":["collection","articles"],"entities":[],"links":[{"rel":["home"],"href":"$designated"}],
						"properties":{"readlists":[{"rel":"readlist","label":"All","href":"/queue"},{"rel":"readlist","label":"Work","href":"/queue?queue=work"}],
						"browseReadlists":[{"rel":"${if (picked) "current" else "readlist"}","label":"Hand Picked","href":"$handPicked"},
						{"rel":"readlist","label":"All","href":"/queue"},{"rel":"readlist","label":"Work","href":"/queue?queue=work"}]},
						"actions":[$chooseHome]}
					""".trimIndent())
				}
			}
		}
		val model = viewModel(lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()))
		model.loadIfNeeded()
		model.select(identity = handPicked, href = handPicked)
		model.invoke(checkNotNull(model.state.value.setHomeAction))
		assertEquals("Hand Picked is now your home readlist.", model.state.value.homeStatus)
		assertNull(model.state.value.setHomeAction)
	}

	@Test
	fun `set Home on the loaded readlist and reopen its cached copy after visiting All`() = runTest {
		val home = "/queue?queue=work"
		val chooseHome = """, {"name":"set-home-readlist","title":"Set Work as home","method":"POST","href":"/choose-home"}"""
		var designated = "/queue"
		server.handle { record ->
			when (record.path) {
				"/choose-home" -> {
					designated = home
					Stub.redirect(to = home)
				}
				"/", "/queue" -> {
					val current = if (record.request.url.queryParameter("queue") == "work") home else "/queue"
					Stub.json(
						200,
						Fixtures.collection(
							listOf(Fixtures.article(if (current == home) "work" else "all")),
							extraLinks = """, {"rel":["home"],"href":"$designated"}""",
							readlistsJson = Fixtures.readlists(current = current),
							tabsJson = Fixtures.tabs(queue = current),
							actionsJson = Fixtures.COLLECTION_ACTIONS + if (current != designated) chooseHome else "",
						),
					)
				}
				else -> Stub.json(404, "{}")
			}
		}
		val directory = folder.newFolder()
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage())
		val live = viewModel(lastViewed = lastViewed, snapshot = store(directory))
		live.loadIfNeeded()
		live.select(identity = home, href = home)
		live.invoke(checkNotNull(live.state.value.setHomeAction))
		assertEquals("Work is now your home readlist.", live.state.value.homeStatus)
		live.select(identity = "/queue", href = "/queue")
		assertEquals(home, live.state.value.readlistMenu.single { it.isHome }.href)

		val offline = viewModel(
			lastViewed = lastViewed,
			snapshot = store(directory),
			network = OfflineSwitch().apply { down = true },
		)
		offline.loadIfNeeded()
		assertEquals(listOf("work"), offline.articleIds)
		assertNull(offline.state.value.setHomeAction)
	}

	@Test
	fun `an offline launch with nothing kept shows the offline empty list`() = runTest {
		val network = OfflineSwitch().apply { down = true }
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage()).apply { remember("/queue?queue=work") }
		val viewModel = viewModel(lastViewed = lastViewed, network = network)

		viewModel.loadIfNeeded()

		assertEquals(listOf("/"), network.refused)
		assertEquals(emptyList<String>(), viewModel.articleIds)
		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER) to true, viewModel.offlineState)
	}

	@Test
	fun `a server error keeps the list and is reported as the server's error, not as offline`() = runTest {
		var failing = false
		server.handle { record ->
			if (failing) Stub.json(500, "{}") else entryPointHandler("a1")(record)
		}
		val viewModel = viewModel()
		viewModel.refresh()

		failing = true
		viewModel.refresh()

		assertEquals(listOf("a1"), viewModel.articleIds)
		assertEquals(ApiError.Server(500, code = null, serverMessage = null).message to false, viewModel.offlineState)
	}

	@Test
	fun `an offline launch does not show a copy older than thirty days`() = runTest {
		server.handle(entryPointHandler("a1"))
		val directory = folder.newFolder()
		viewModel(snapshot = store(directory)).loadIfNeeded()

		val network = OfflineSwitch().apply { down = true }
		val later = viewModel(
			network = network,
			snapshot = store(directory, now = { Instant.EPOCH.plus(Duration.ofDays(31)) }),
		)
		later.loadIfNeeded()

		assertEquals(emptyList<String>(), later.articleIds)
		assertEquals(true, later.state.value.isOffline)
	}

	@Test
	fun `a refresh answered by the network ends offline`() = runTest {
		var rows = listOf("a1")
		server.handle { record -> entryPointHandler(*rows.toTypedArray())(record) }
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		network.down = true
		viewModel.refresh()

		network.down = false
		rows = listOf("b1", "a1")
		viewModel.refresh()

		assertEquals(listOf("b1", "a1"), viewModel.articleIds)
		assertEquals(null to false, viewModel.offlineState)
	}

	@Test
	fun `a next page answered by the network after an offline refresh ends offline`() = runTest {
		server.handle(twoPageHandler())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		network.down = true
		viewModel.refresh()
		val whileOffline = viewModel.offlineState

		network.down = false
		viewModel.loadMore()

		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER) to true, whileOffline)
		assertEquals(listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
		assertEquals(null to false, viewModel.offlineState)
	}

	@Test
	fun `a next page answered by the network after an offline write ends offline`() = runTest {
		server.handle(twoPageHandler())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		network.down = true
		viewModel.invoke(advertisedAction(viewModel.state.value.articles.first(), "update-status"))
		val whileOffline = viewModel.offlineState

		network.down = false
		viewModel.loadMore()

		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER) to true, whileOffline)
		assertEquals(null to false, viewModel.offlineState)
	}

	@Test
	fun `a list read that lands after sign-out leaves nothing to read offline`() = runTest {
		val gate = Gate()
		val reads = AtomicInteger()
		server.handle { record ->
			val stub = entryPointHandler("a1")(record)
			if (reads.incrementAndGet() == 1) gate.holding(stub) else stub
		}
		val snapshot = store(folder.newFolder())
		val viewModel = viewModel(snapshot = snapshot, ioDispatcher = Dispatchers.IO)

		val read = launch { viewModel.refresh() }
		awaitArrival(gate)
		snapshot.purge()
		gate.release()
		read.join()

		assertEquals(emptyList<String>(), viewModel.articleIds)
		assertEquals(null, snapshot.firstPage(null))
	}

	@Test
	fun `a late page for a tab the reader left is not stored`() = runTest {
		val gate = Gate()
		val holding = AtomicBoolean(false)
		server.handle { record ->
			val status = record.request.url.queryParameter("status")
			val id = if (holding.get()) "$status-late" else "$status-kept"
			val stub = Stub.json(200, Fixtures.collection(listOf(Fixtures.article(id)), tabsJson = Fixtures.statusTabs(status ?: "unread")))
			when {
				record.path == "/" -> Stub.redirect(to = "/queue?status=unread")
				holding.get() && status == "unread" -> gate.holding(stub)
				else -> stub
			}
		}
		val directory = folder.newFolder()
		val viewModel = viewModel(snapshot = store(directory), ioDispatcher = Dispatchers.IO)
		viewModel.refresh()
		holding.set(true)

		val late = launch { viewModel.refresh() }
		awaitArrival(gate)
		viewModel.selectTab("/queue?status=read")
		gate.release()
		late.join()

		assertEquals(listOf("read-late"), viewModel.articleIds)
		assertEquals(listOf("unread-kept"), store(directory).firstPage("/queue?status=unread")?.articles?.map { it.id })
	}

	@Test
	fun `an answer after a sign-out is not remembered`() = runTest {
		val gate = Gate()
		val reads = AtomicInteger()
		server.handle { record ->
			val stub = readlistedHandler()(record)
			if (record.path == "/queue" && reads.incrementAndGet() == 1) gate.holding(stub) else stub
		}
		val snapshot = store(folder.newFolder())
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage())
		val viewModel = viewModel(snapshot = snapshot, lastViewed = lastViewed, ioDispatcher = Dispatchers.IO)

		val read = launch { viewModel.refresh() }
		awaitArrival(gate)
		snapshot.purge()
		gate.release()
		read.join()

		assertEquals(listOf(null, null), listOf(lastViewed.href, lastViewed.currentTabHref))
		assertEquals(null, snapshot.firstPage(null))
	}

	@Test
	fun `an action that fails after a readlist switch shows nothing`() = runTest {
		val gate = Gate()
		server.handle { record ->
			if (record.path == "/queue/a1/status") gate.holding(Stub.json(500, "{}")) else readlistedHandler()(record)
		}
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()

		val mutation = launch { viewModel.invoke(advertisedAction(viewModel.state.value.articles.first(), "update-status")) }
		awaitArrival(gate)
		viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work")
		gate.release()
		mutation.join()

		assertEquals(listOf("w1") to null, viewModel.articleIds to viewModel.state.value.errorText)
	}

	@Test
	fun `a refresh answered out of order does not replace the stored page`() = runTest {
		val gate = Gate()
		val reads = AtomicInteger()
		server.handle { record ->
			when (reads.incrementAndGet()) {
				1 -> gate.holding(entryPointHandler("older")(record))
				else -> entryPointHandler("newer")(record)
			}
		}
		val snapshot = store(folder.newFolder())
		val viewModel = viewModel(snapshot = snapshot, ioDispatcher = Dispatchers.IO)

		val older = launch { viewModel.refresh() }
		awaitArrival(gate)
		viewModel.refresh()
		gate.release()
		older.join()

		assertEquals(listOf("newer"), viewModel.articleIds)
		assertEquals(listOf("newer"), snapshot.firstPage(null)?.articles?.map { it.id })
	}

	@Test
	fun `no row is polled while the list is offline, and polling resumes once back online`() = runTest {
		server.handle(oneRowCountingToReady())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		val pollsOnline = cardPolls()

		network.down = true
		viewModel.refresh()
		advanceSeconds(60)

		assertEquals(listOf("/"), network.refused)
		assertEquals(pollsOnline, cardPolls())

		network.down = false
		viewModel.refresh()
		advanceSeconds(3)

		assertEquals(pollsOnline + "1", cardPolls())
	}

	@Test
	fun `a refresh that cannot reach the network stops a running poll even with nothing kept`() = runTest {
		server.handle(oneRowCountingToReady())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network, snapshot = store(folder.newFile("not-a-dir")))
		viewModel.refresh()
		val pollsOnline = cardPolls()

		network.down = true
		viewModel.refresh()
		advanceSeconds(60)

		assertEquals(listOf("/"), network.refused)
		assertEquals(pollsOnline, cardPolls())
		assertEquals(true, viewModel.state.value.isOffline)
	}

	@Test
	fun `a write that cannot reach the network shows the offline sentence and keeps the rows`() = runTest {
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		val target = viewModel.state.value.articles.first()

		network.down = true
		viewModel.invoke(advertisedAction(target, "update-status"))

		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER), viewModel.state.value.errorText)
		assertEquals(listOf("a1", "a2"), viewModel.articleIds)
	}

	@Test
	fun `an offline refresh after a write shows the list the write left`() = runTest {
		server.handle { record ->
			when {
				record.path.endsWith("/delete") -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a2"))))
				record.path == "/" -> Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1"), Fixtures.article("a2"))))
				else -> Stub.json(404, "{}")
			}
		}
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		viewModel.invoke(advertisedAction(viewModel.state.value.articles.first(), "delete"))

		network.down = true
		viewModel.refresh()

		assertEquals(listOf("a2"), viewModel.articleIds)
		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER) to true, viewModel.offlineState)
	}

	@Test
	fun `paging offline shows the kept next page`() = runTest {
		server.handle(twoPageHandler())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()
		viewModel.loadMore()
		viewModel.refresh()

		network.down = true
		viewModel.loadMore()

		assertEquals(listOf("a1", "a2", "a3", "a4"), viewModel.articleIds)
		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER) to true, viewModel.offlineState)
	}

	@Test
	fun `paging offline with no kept next page keeps the rows under the offline sentence`() = runTest {
		server.handle(twoPageHandler())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.refresh()

		network.down = true
		viewModel.loadMore()

		assertEquals(listOf("a1", "a2"), viewModel.articleIds)
		assertEquals(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER), viewModel.state.value.errorText)
	}

	@Test
	fun `a kept page does not count as showing an unseen save`() = runTest {
		server.handle(entryPointHandler("a1"))
		val directory = folder.newFolder()
		viewModel(snapshot = store(directory)).loadIfNeeded()
		val unseenSave = UnseenSave(folder.newFolder())
		unseenSave.record()

		val network = OfflineSwitch().apply { down = true }
		val offline = viewModel(unseenSave = unseenSave, network = network, snapshot = store(directory))
		offline.loadIfNeeded()
		val keptAfterOffline = unseenSave.exists

		network.down = false
		offline.refresh()

		assertEquals(listOf(true, false), listOf(keptAfterOffline, unseenSave.exists))
	}

	@Test
	fun `an offline launch with nothing remembered shows the kept entry point`() = runTest {
		server.handle(entryPointHandler("a1", "a2"))
		val directory = folder.newFolder()
		val online = viewModel(snapshot = store(directory))
		online.loadIfNeeded()

		val network = OfflineSwitch().apply { down = true }
		val offline = viewModel(network = network, snapshot = store(directory))
		offline.loadIfNeeded()

		assertEquals(online.articleIds, offline.articleIds)
		assertEquals(listOf("/"), network.refused)
	}

	@Test
	fun `an offline tab switch shows that tab's kept rows`() = runTest {
		server.handle { record ->
			when {
				record.path == "/" || record.path == "/queue" && record.request.url.queryParameter("status") == null ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("u1")), tabsJson = Fixtures.tabs()))
				record.path == "/queue" && record.request.url.queryParameter("status") == "read" ->
					Stub.json(200, Fixtures.collection(listOf(Fixtures.article("r1")), tabsJson = Fixtures.tabs(currentLabel = "Read")))
				else -> Stub.json(404, "{}")
			}
		}
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.loadIfNeeded()
		viewModel.selectTab("/queue?status=read")
		viewModel.selectTab("/queue")

		network.down = true
		viewModel.selectTab("/queue?status=read")

		assertEquals(listOf("r1"), viewModel.articleIds)
		assertEquals(listOf("/queue?status=read"), network.refused)
	}

	@Test
	fun `a kept page leaves the reader's share destinations alone`() = runTest {
		server.handle { record ->
			if (record.path == "/") {
				Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), readlistsJson = Fixtures.readlists()))
			} else {
				Stub.json(404, "{}")
			}
		}
		val directory = folder.newFolder()
		viewModel(snapshot = store(directory)).loadIfNeeded()

		val shareTarget = ShareTarget(InMemoryReaderChoiceStorage()).apply { record(setOf("/queue?readlist=r")) }
		val network = OfflineSwitch().apply { down = true }
		val offline = viewModel(shareTarget = shareTarget, network = network, snapshot = store(directory))
		offline.loadIfNeeded()
		offline.shareTargetReconciliation?.join()

		assertEquals(setOf("/queue?readlist=r"), shareTarget.hrefs)
		assertEquals(listOf("/"), network.refused)
	}

	private class ScriptedDownload(
		private val failure: Exception? = null,
		val finish: CompletableDeferred<Unit> = CompletableDeferred(),
		private val events: MutableList<String> = mutableListOf(),
		private val outcome: OfflineDownloadOutcome = OfflineDownloadOutcome.Downloaded,
		private val record: suspend () -> Unit = {},
	) {
		val requests = mutableListOf<OfflineDownloadRequest>()
		var report: (OfflineDownloadProgress) -> Unit = {}

		suspend fun run(request: OfflineDownloadRequest, report: (OfflineDownloadProgress) -> Unit): OfflineDownloadOutcome {
			requests += request
			this.report = report
			try {
				record()
				finish.await()
				if (failure != null) throw failure
				return outcome
			} finally {
				events += "download ended"
			}
		}
	}

	private fun offlineDownloadHandler(accountDeleted: AtomicBoolean = AtomicBoolean(false)): (Record) -> Stub = { record ->
		when {
			accountDeleted.get() -> if (record.path == "/oauth/token") Stub.json(400, """{"error":"invalid_grant"}""") else Stub.json(401, "{}")
			record.path == "/" -> Stub.redirect(to = "/queue")
			record.path == "/queue" ->
				Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), actionsJson = CREATE_SESSION, tabsJson = Fixtures.tabs()))
			else -> Stub.json(404, "{}")
		}
	}

	@Test
	fun `the offline download starts from the first advertised tab once a page has applied`() = runTest {
		server.handle(offlineDownloadHandler())
		val viewModel = viewModel()
		val before = viewModel.state.value.offlineDownloadHref

		viewModel.loadIfNeeded()

		assertEquals(listOf(null, "/queue"), listOf(before, viewModel.state.value.offlineDownloadHref))
	}

	@Test
	fun `starting the offline download asks for the first tab with the advertised session action and shows each report`() = runTest {
		server.handle(offlineDownloadHandler())
		val download = ScriptedDownload()
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()

		viewModel.downloadUnreadOffline()
		val starting = viewModel.state.value.offlineDownload
		runCurrent()
		download.report(OfflineDownloadProgress(completed = 1, total = 4))

		assertEquals(
			listOf(
				OfflineDownloadProgress(completed = 0, total = 0),
				listOf(
					OfflineDownloadRequest(
						startHref = "/queue",
						sessionAction = SirenAction(name = "create-session", href = "/custom/session", method = "POST", title = null, type = null, fields = null),
					),
				),
				OfflineDownloadProgress(completed = 1, total = 4),
			),
			listOf(starting, download.requests, viewModel.state.value.offlineDownload),
		)
	}

	@Test
	fun `a second start during a run starts nothing`() = runTest {
		server.handle(offlineDownloadHandler())
		val download = ScriptedDownload()
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()

		viewModel.downloadUnreadOffline()
		runCurrent()
		viewModel.downloadUnreadOffline()
		runCurrent()

		assertEquals(1, download.requests.size)
	}

	@Test
	fun `a finished run clears its progress and a new start runs again`() = runTest {
		server.handle(offlineDownloadHandler())
		val download = ScriptedDownload(finish = CompletableDeferred(Unit))
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()

		viewModel.downloadUnreadOffline()
		runCurrent()
		val afterFirst = viewModel.state.value.offlineDownload
		viewModel.downloadUnreadOffline()
		runCurrent()

		assertEquals(listOf(null, 2), listOf(afterFirst, download.requests.size))
	}

	@Test
	fun `cancelling the offline download ends it and clears the row without an error`() = runTest {
		server.handle(offlineDownloadHandler())
		val events = mutableListOf<String>()
		val download = ScriptedDownload(events = events)
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()
		viewModel.downloadUnreadOffline()
		runCurrent()

		viewModel.closeOfflineDownload()
		runCurrent()

		assertEquals(
			listOf(listOf("download ended"), null, null),
			listOf(events, viewModel.state.value.offlineDownload, viewModel.state.value.errorText),
		)
	}

	@Test
	fun `stopping the offline download returns once the run has ended`() = runTest {
		server.handle(offlineDownloadHandler())
		val events = mutableListOf<String>()
		val download = ScriptedDownload(events = events)
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()
		viewModel.downloadUnreadOffline()
		runCurrent()

		viewModel.stopOfflineDownload()
		events += "stopped"

		assertEquals(listOf("download ended", "stopped"), events)
	}

	@Test
	fun `stopping with no offline download running starts nothing`() = runTest {
		server.handle(offlineDownloadHandler())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.stopOfflineDownload()

		assertEquals(null, viewModel.state.value.offlineDownload)
	}

	@Test
	fun `an offline download that loses the network shows the offline sentence and clears the row`() = runTest {
		server.handle(offlineDownloadHandler())
		val download = ScriptedDownload(failure = UnknownHostException("offline"), finish = CompletableDeferred(Unit))
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()

		viewModel.downloadUnreadOffline()
		runCurrent()

		assertEquals(
			listOf(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER), null),
			listOf(viewModel.state.value.errorText, viewModel.state.value.offlineDownload),
		)
	}

	@Test
	fun `an offline download refused for an expired session signs out once the run has ended`() = runTest {
		server.handle(offlineDownloadHandler())
		val events = mutableListOf<String>()
		val download = ScriptedDownload(failure = ApiError.Unauthorized(), finish = CompletableDeferred(Unit), events = events)
		val viewModel = viewModel(downloadUnreadOffline = download::run, onSessionExpired = { events += "expired" })
		viewModel.loadIfNeeded()

		viewModel.downloadUnreadOffline()
		runCurrent()

		assertEquals(listOf("download ended", "expired"), events)
	}

	@Test
	fun `a list read that finds the session expired ends a running download before signing out`() = runTest {
		val accountDeleted = AtomicBoolean(false)
		server.handle(offlineDownloadHandler(accountDeleted))
		val events = mutableListOf<String>()
		val download = ScriptedDownload(events = events)
		val viewModel = viewModel(downloadUnreadOffline = download::run, onSessionExpired = { events += "expired" })
		viewModel.loadIfNeeded()
		viewModel.downloadUnreadOffline()
		runCurrent()

		accountDeleted.set(true)
		viewModel.refresh()
		runCurrent()

		assertEquals(listOf("download ended", "expired"), events)
	}

	private fun TestScope.manifestOn(directory: File): OfflineDownloadManifest =
		OfflineDownloadManifest(directory, StandardTestDispatcher(testScheduler))

	@Test
	fun `an interrupted run on disk is offered and a finished one is not`() = runTest {
		server.handle(offlineDownloadHandler())
		val manifest = manifestOn(folder.newFolder())
		manifest.recordRun(OfflineDownloadRun(total = 1296, completed = 312))
		val viewModel = viewModel(manifest = manifest)
		viewModel.loadIfNeeded()

		viewModel.offerInterruptedDownload()
		val interrupted = viewModel.state.value.offlineDownloadStatus
		manifest.recordRun(OfflineDownloadRun(total = 2, completed = 2))
		viewModel.offerInterruptedDownload()

		assertEquals(
			listOf(OfflineDownloadStatus.Resumable(OfflineDownloadRun(total = 1296, completed = 312)), null),
			listOf(interrupted, viewModel.state.value.offlineDownloadStatus),
		)
	}

	@Test
	fun `an interrupted run is offered only once a page has applied`() = runTest {
		server.handle(offlineDownloadHandler())
		val manifest = manifestOn(folder.newFolder())
		manifest.recordRun(OfflineDownloadRun(total = 1296, completed = 312))
		val viewModel = viewModel(manifest = manifest)

		viewModel.offerInterruptedDownload()
		val beforePage = viewModel.state.value.offlineDownloadStatus
		viewModel.loadIfNeeded()

		assertEquals(
			listOf(null, OfflineDownloadStatus.Resumable(OfflineDownloadRun(total = 1296, completed = 312))),
			listOf(beforePage, viewModel.state.value.offlineDownloadStatus),
		)
	}

	@Test
	fun `continuing an interrupted run starts the download from the first tab and hides the offer`() = runTest {
		server.handle(offlineDownloadHandler())
		val manifest = manifestOn(folder.newFolder())
		manifest.recordRun(OfflineDownloadRun(total = 1296, completed = 312))
		val download = ScriptedDownload()
		val viewModel = viewModel(downloadUnreadOffline = download::run, manifest = manifest)
		viewModel.loadIfNeeded()
		viewModel.offerInterruptedDownload()
		val offered = viewModel.state.value.offlineDownloadStatus

		viewModel.downloadUnreadOffline()
		runCurrent()

		val state = viewModel.state.value
		assertEquals(
			listOf(
				OfflineDownloadStatus.Resumable(OfflineDownloadRun(total = 1296, completed = 312)),
				listOf("/queue"),
				OfflineDownloadProgress(completed = 0, total = 0),
				null,
				OfflineDownloadStatus.Running(OfflineDownloadProgress(completed = 0, total = 0)),
			),
			listOf(offered, download.requests.map { it.startHref }, state.offlineDownload, state.interruptedOfflineDownload, state.offlineDownloadStatus),
		)
	}

	@Test
	fun `an offer read that lands after a run has started holds no interrupted run`() = runTest {
		server.handle(offlineDownloadHandler())
		val manifest = manifestOn(folder.newFolder())
		manifest.recordRun(OfflineDownloadRun(total = 3, completed = 1))
		val viewModel = viewModel(downloadUnreadOffline = ScriptedDownload()::run, manifest = manifest)
		viewModel.loadIfNeeded()
		launch { viewModel.offerInterruptedDownload() }

		viewModel.downloadUnreadOffline()
		runCurrent()

		val state = viewModel.state.value
		assertEquals(
			listOf(OfflineDownloadProgress(completed = 0, total = 0), null),
			listOf(state.offlineDownload, state.interruptedOfflineDownload),
		)
	}

	@Test
	fun `a run with failures says how many articles it could not store and a clean run says nothing`() = runTest {
		server.handle(offlineDownloadHandler())
		val partial = ScriptedDownload(
			finish = CompletableDeferred(Unit),
			outcome = OfflineDownloadOutcome.PartiallyDownloaded(failed = 1, notReady = 0, total = 2),
		)
		val clean = ScriptedDownload(finish = CompletableDeferred(Unit))
		val partialList = viewModel(downloadUnreadOffline = partial::run)
		val cleanList = viewModel(downloadUnreadOffline = clean::run)
		partialList.loadIfNeeded()
		cleanList.loadIfNeeded()

		partialList.downloadUnreadOffline()
		cleanList.downloadUnreadOffline()
		runCurrent()

		assertEquals(
			listOf(
				listOf("1 of 2 articles couldn't be downloaded for offline reading", null, null),
				listOf(null, null, null),
			),
			listOf(partialList, cleanList).map { list ->
				list.state.value.let { listOf(it.offlineDownloadFailureText, it.offlineDownload, it.offlineDownloadStatus) }
			},
		)
	}

	@Test
	fun `a run's failure sentence survives the foreground reload that follows it`() = runTest {
		server.handle(offlineDownloadHandler())
		val download = ScriptedDownload(
			finish = CompletableDeferred(Unit),
			outcome = OfflineDownloadOutcome.PartiallyDownloaded(failed = 21, notReady = 0, total = 43),
		)
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()
		viewModel.handleBackground()
		viewModel.downloadUnreadOffline()
		runCurrent()

		viewModel.handleForeground()

		assertEquals(
			"21 of 43 articles couldn't be downloaded for offline reading",
			viewModel.state.value.offlineDownloadFailureText,
		)
	}

	@Test
	fun `dismissing the failure sentence clears it`() = runTest {
		server.handle(offlineDownloadHandler())
		val download = ScriptedDownload(
			finish = CompletableDeferred(Unit),
			outcome = OfflineDownloadOutcome.PartiallyDownloaded(failed = 1, notReady = 0, total = 2),
		)
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()
		viewModel.downloadUnreadOffline()
		runCurrent()
		val shown = viewModel.state.value.offlineDownloadFailureText

		viewModel.dismissOfflineDownloadFailure()

		assertEquals(
			listOf("1 of 2 articles couldn't be downloaded for offline reading", null),
			listOf(shown, viewModel.state.value.offlineDownloadFailureText),
		)
	}

	@Test
	fun `starting a new run clears the last run's failure sentence`() = runTest {
		server.handle(offlineDownloadHandler())
		var runs = 0
		val viewModel = viewModel(
			downloadUnreadOffline = { _, _ ->
				runs += 1
				if (runs == 1) OfflineDownloadOutcome.PartiallyDownloaded(failed = 1, notReady = 0, total = 2) else awaitCancellation()
			},
		)
		viewModel.loadIfNeeded()
		viewModel.downloadUnreadOffline()
		runCurrent()
		val shown = viewModel.state.value.offlineDownloadFailureText

		viewModel.downloadUnreadOffline()
		runCurrent()

		assertEquals(
			listOf("1 of 2 articles couldn't be downloaded for offline reading", null),
			listOf(shown, viewModel.state.value.offlineDownloadFailureText),
		)
	}

	@Test
	fun `a cancelled run is offered to continue from where it stopped`() = runTest {
		server.handle(offlineDownloadHandler())
		val manifest = manifestOn(folder.newFolder())
		val download = ScriptedDownload(record = { manifest.recordRun(OfflineDownloadRun(total = 2, completed = 1)) })
		val viewModel = viewModel(downloadUnreadOffline = download::run, manifest = manifest)
		viewModel.loadIfNeeded()
		viewModel.downloadUnreadOffline()
		runCurrent()

		viewModel.closeOfflineDownload()
		runCurrent()

		val state = viewModel.state.value
		assertEquals(
			listOf(null, OfflineDownloadStatus.Resumable(OfflineDownloadRun(total = 2, completed = 1)), null),
			listOf(state.offlineDownload, state.offlineDownloadStatus, state.errorText),
		)
	}

	@Test
	fun `a run that loses the network shows the offline sentence and offers to continue`() = runTest {
		server.handle(offlineDownloadHandler())
		val manifest = manifestOn(folder.newFolder())
		val download = ScriptedDownload(
			failure = UnknownHostException("offline"),
			finish = CompletableDeferred(Unit),
			record = { manifest.recordRun(OfflineDownloadRun(total = 2, completed = 1)) },
		)
		val viewModel = viewModel(downloadUnreadOffline = download::run, manifest = manifest)
		viewModel.loadIfNeeded()

		viewModel.downloadUnreadOffline()
		runCurrent()

		assertEquals(
			listOf(EnUsTranslations.text(TranslationKey.OFFLINE_BANNER), OfflineDownloadStatus.Resumable(OfflineDownloadRun(total = 2, completed = 1))),
			listOf(viewModel.state.value.errorText, viewModel.state.value.offlineDownloadStatus),
		)
	}

	@Test
	fun `closing with no download row leaves the run on disk`() = runTest {
		server.handle(offlineDownloadHandler())
		val directory = folder.newFolder()
		val manifest = manifestOn(directory)
		manifest.recordRun(OfflineDownloadRun(total = 2, completed = 1))
		val viewModel = viewModel(manifest = manifest)

		viewModel.closeOfflineDownload()
		runCurrent()

		assertEquals(
			listOf(null, OfflineDownloadRun(total = 2, completed = 1)),
			listOf(viewModel.state.value.offlineDownloadStatus, manifestOn(directory).incompleteRun()),
		)
	}

	@Test
	fun `dismissing the offer hides it at once and forgets the run on disk`() = runTest {
		server.handle(offlineDownloadHandler())
		val directory = folder.newFolder()
		val manifest = manifestOn(directory)
		manifest.recordRun(OfflineDownloadRun(total = 2, completed = 1))
		val viewModel = viewModel(manifest = manifest)
		viewModel.loadIfNeeded()
		viewModel.offerInterruptedDownload()
		val offered = viewModel.state.value.offlineDownloadStatus

		viewModel.closeOfflineDownload()
		val hidden = viewModel.state.value.offlineDownloadStatus
		runCurrent()

		assertEquals(
			listOf(OfflineDownloadStatus.Resumable(OfflineDownloadRun(total = 2, completed = 1)), null, null),
			listOf(offered, hidden, manifestOn(directory).incompleteRun()),
		)
	}

	private fun targets(prefix: String): List<String> = server.records.map { it.target }.filter { it.startsWith(prefix) }

	private fun sortedHandler(vararg answers: Pair<String, (Record) -> Stub>): (Record) -> Stub {
		val given = answers.toMap()
		return { record ->
			val answer = given[record.target]
			when {
				answer != null -> answer(record)
				record.target == "/" -> Stub.redirect(to = "/sample/tab-a?dir=desc")
				record.target == "/sample/tab-a?dir=desc" || record.target == Fixtures.NEWEST_HREF ->
					Stub.json(200, Fixtures.sorted(listOf("m", "a"), order = "desc", next = "/sample/p7"))
				record.target == "/sample/tab-a?dir=asc" || record.target == Fixtures.OLDEST_HREF ->
					Stub.json(200, Fixtures.sorted(listOf("z", "a"), order = "asc", next = "/sample/p8"))
				record.target == "/sample/p7" -> Stub.json(200, Fixtures.sorted(listOf("z"), order = "desc"))
				record.target == "/sample/p8" -> Stub.json(200, Fixtures.sorted(listOf("m"), order = "asc"))
				record.target == "/sample/tab-b?dir=desc" -> Stub.json(200, Fixtures.sorted(listOf("r"), order = "desc", tab = "tab-b"))
				else -> Stub.json(404, "{}")
			}
		}
	}

	private fun ReadingListViewModel.sort(label: String): SortChoice = state.value.sortChoices.first { it.label == label }

	private val ReadingListViewModel.currentSort: String? get() = state.value.sortChoices.firstOrNull { it.isCurrent }?.label

	private fun ListReplacement?.isFor(href: String): Boolean = this?.href == href

	private val html = Stub(200, headers = mapOf("Content-Type" to "text/html"), body = "<p>Sign in</p>".toByteArray())

	@Test
	fun `an order is requested at its exact href`() = runTest {
		server.handle(sortedHandler())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.selectSort(viewModel.sort("Oldest first"))
		val replaced = viewModel.articleIds
		viewModel.loadMore()

		assertEquals(listOf(Fixtures.OLDEST_HREF), targets("/sample/r"))
		assertEquals(listOf("z", "a") to listOf("z", "a", "m"), replaced to viewModel.articleIds)
		assertEquals("Oldest first", viewModel.currentSort)
		assertEquals(1, viewModel.state.value.acceptedReplacements)
	}

	@Test
	fun `the order shown is the server's answer`() = runTest {
		val plain = Fixtures.collection(listOf(Fixtures.article("p")), tabsJson = Fixtures.tabs())
		server.handle(
			sortedHandler(
				Fixtures.OLDEST_HREF to { Stub.json(200, Fixtures.sorted(listOf("m"), order = "desc")) },
				Fixtures.NEWEST_HREF to { Stub.json(200, plain) },
			),
		)
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.selectSort(viewModel.sort("Oldest first"))
		val answered = viewModel.currentSort to viewModel.state.value.totalLabel
		viewModel.selectSort(viewModel.sort("Newest first"))

		assertEquals("Newest first" to "41 Saved Articles", answered)
		assertEquals(listOf("p"), viewModel.articleIds)
		assertEquals(emptyList<SortChoice>() to null, viewModel.state.value.sortChoices to viewModel.state.value.totalLabel)
	}

	private fun oldPageAfterASort(status: Int) = runTest {
		val gate = Gate()
		server.handle(sortedHandler("/sample/p7" to { gate.holding(Stub.json(status, Fixtures.sorted(listOf("old"), order = "desc"))) }))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()

		val paging = launch { viewModel.loadMore() }
		awaitArrival(gate)
		viewModel.selectSort(viewModel.sort("Oldest first"))
		gate.release()
		paging.join()

		assertEquals(listOf("z", "a") to null, viewModel.articleIds to viewModel.state.value.errorText)
		viewModel.loadMore()
		assertEquals(listOf("z", "a", "m"), viewModel.articleIds)
	}

	@Test
	fun `an old next page after a sort changes nothing`() = oldPageAfterASort(status = 200)

	@Test
	fun `an old next page that fails after a sort shows nothing`() = oldPageAfterASort(status = 500)

	private fun twoSubmits(earlierStatus: Int) = runTest {
		val gate = Gate()
		server.handle(sortedHandler(Fixtures.OLDEST_HREF to { gate.holding(Stub.json(earlierStatus, Fixtures.sorted(listOf("old"), order = "asc"))) }))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()

		val earlier = launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(gate)
		viewModel.selectSort(viewModel.sort("Oldest first"))
		viewModel.selectSort(viewModel.sort("Newest first"))
		gate.release()
		earlier.join()

		assertEquals(listOf(Fixtures.OLDEST_HREF, Fixtures.NEWEST_HREF), targets("/sample/r"))
		assertEquals(listOf("m", "a") to "Newest first", viewModel.articleIds to viewModel.currentSort)
		assertEquals(null to null, viewModel.state.value.replacementFailure to viewModel.state.value.pendingReplacement)
	}

	@Test
	fun `only the latest of two submits shows`() = twoSubmits(earlierStatus = 200)

	@Test
	fun `a superseded submit that fails shows nothing`() = twoSubmits(earlierStatus = 500)

	@Test
	fun `a failed sort keeps the list`() = runTest {
		val network = OfflineSwitch()
		val answer = AtomicReference(html)
		server.handle(sortedHandler(Fixtures.OLDEST_HREF to { answer.get() }))
		val snapshot = store(folder.newFolder())
		val viewModel = viewModel(network = network, snapshot = snapshot)
		viewModel.loadIfNeeded()
		viewModel.loadMore()
		val stored = snapshot.firstPage(null)?.articles?.map { it.id }
		snapshot.keepFirstPage(checkNotNull(snapshot.firstPage(null)), href = Fixtures.OLDEST_HREF, generation = snapshot.generation)
		fun kept() = listOf(
			viewModel.articleIds,
			viewModel.currentSort,
			viewModel.state.value.replacementFailure.isFor(Fixtures.OLDEST_HREF),
			viewModel.state.value.isOffline,
			viewModel.state.value.errorText,
		)
		val expected = listOf(listOf("m", "a", "z"), "Newest first", true, false, null)

		viewModel.selectSort(viewModel.sort("Oldest first"))
		assertEquals("another format", expected, kept())

		answer.set(Stub.json(200, Fixtures.collection(listOf(Fixtures.article("q")))))
		viewModel.retryReplacement()
		assertEquals("no current tab", expected, kept())

		network.down = true
		viewModel.retryReplacement()
		assertEquals("no connection", expected, kept())
		assertEquals(stored, snapshot.firstPage("/sample/tab-a?dir=desc")?.articles?.map { it.id })

		network.down = false
		answer.set(Stub.json(200, Fixtures.sorted(listOf("z"), order = "asc")))
		viewModel.retryReplacement()

		assertEquals(listOf("z") to null, viewModel.articleIds to viewModel.state.value.replacementFailure)
		assertEquals(List(3) { Fixtures.OLDEST_HREF }, targets("/sample/r"))
	}

	@Test
	fun `a failure can be dismissed and there is then nothing to retry`() = runTest {
		server.handle(sortedHandler(Fixtures.OLDEST_HREF to { Stub.json(500, "{}") }))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.selectSort(viewModel.sort("Oldest first"))

		viewModel.dismissReplacementFailure()
		viewModel.retryReplacement()

		assertEquals(null to 1, viewModel.state.value.replacementFailure to targets("/sample/r").size)
	}

	@Test
	fun `a sort the server refuses shows its messages`() = runTest {
		server.handle(sortedHandler(Fixtures.OLDEST_HREF to { Stub.json(403, Fixtures.accountLockedError()) }))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.selectSort(viewModel.sort("Oldest first"))

		assertEquals(1 to null, viewModel.state.value.messages.size to viewModel.state.value.replacementFailure)
		assertEquals(listOf("m", "a"), viewModel.articleIds)
	}

	@Test
	fun `a sort refused for its credentials keeps the list and asks for the session handling`() = runTest {
		var expired = 0
		server.handle(
			sortedHandler(
				Fixtures.OLDEST_HREF to { Stub.json(401, "{}") },
				"/oauth/token" to { Stub.json(400, """{"error":"invalid_grant"}""") },
			),
		)
		val viewModel = viewModel(onSessionExpired = { expired += 1 })
		viewModel.loadIfNeeded()

		viewModel.selectSort(viewModel.sort("Oldest first"))

		assertEquals(1 to listOf("m", "a"), expired to viewModel.articleIds)
		assertTrue(viewModel.state.value.replacementFailure.isFor(Fixtures.OLDEST_HREF))
	}

	@Test
	fun `a refresh keeps the failure message`() = runTest {
		val gate = Gate()
		server.handle(sortedHandler(Fixtures.OLDEST_HREF to { gate.holding(Stub.json(500, "{}")) }))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()

		val sort = launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(gate)
		viewModel.refresh()
		gate.release()
		sort.join()
		val afterTheOwedRead = viewModel.state.value.replacementFailure.isFor(Fixtures.OLDEST_HREF)
		viewModel.refresh()

		assertEquals(listOf(true, true), listOf(afterTheOwedRead, viewModel.state.value.replacementFailure.isFor(Fixtures.OLDEST_HREF)))
	}

	@Test
	fun `a page in flight during a failed sort lands once`() = runTest {
		val paging = Gate()
		val sorting = Gate()
		server.handle(
			sortedHandler(
				"/sample/p7" to { paging.holding(Stub.json(200, Fixtures.sorted(listOf("z"), order = "desc"))) },
				Fixtures.OLDEST_HREF to { sorting.holding(Stub.json(500, "{}")) },
			),
		)
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()

		val page = launch { viewModel.loadMore() }
		awaitArrival(paging)
		val sort = launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(sorting)
		paging.release()
		page.join()
		val whilePending = viewModel.articleIds
		sorting.release()
		sort.join()
		viewModel.loadMore()

		assertEquals(listOf("m", "a", "z") to listOf("m", "a", "z"), whilePending to viewModel.articleIds)
		assertEquals(listOf("/sample/p7"), targets("/sample/p"))
	}

	private fun readsOwedDuringASort(status: Int, accepted: String) = runTest {
		val sorting = Gate()
		val owed = Gate()
		val reads = AtomicInteger()
		val held: (Record) -> Stub = { record ->
			val stub = Stub.json(200, Fixtures.sorted(listOf("fresh"), order = accepted, next = "/sample/p7"))
			if (reads.incrementAndGet() == (if (record.target.endsWith("desc")) 2 else 1)) owed.holding(stub) else stub
		}
		server.handle(
			sortedHandler(
				Fixtures.OLDEST_HREF to { sorting.holding(Stub.json(status, Fixtures.sorted(listOf("z", "a"), order = "asc", next = "/sample/p8"))) },
				"/sample/tab-a?dir=$accepted" to held,
			),
		)
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val readsBefore = targets("/sample/tab-a").size
		val settlesBefore = viewModel.state.value.footerIdentity.settles

		val sort = launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(sorting)
		viewModel.refresh()
		viewModel.handleForeground()
		viewModel.readerStatusChanged()
		viewModel.loadMore()
		val readsWhilePending = targets("/sample/tab-a").size
		sorting.release()
		awaitArrival(owed)
		viewModel.loadMore()
		val settlesWhileOwed = viewModel.state.value.footerIdentity.settles
		owed.release()
		sort.join()

		assertEquals(readsBefore, readsWhilePending)
		assertEquals("one read, at the accepted href", listOf("/sample/tab-a?dir=$accepted"), targets("/sample/tab-a").drop(readsBefore))
		assertEquals("no page load beside the owed read", emptyList<String>(), targets("/sample/p"))
		assertEquals(settlesBefore to settlesBefore + 1, settlesWhileOwed to viewModel.state.value.footerIdentity.settles)
		assertEquals(listOf("fresh"), viewModel.articleIds)
	}

	@Test
	fun `a refresh during a sort runs once afterwards`() = readsOwedDuringASort(status = 200, accepted = "asc")

	@Test
	fun `a refresh during a failed sort runs once afterwards`() = readsOwedDuringASort(status = 500, accepted = "desc")

	private fun actionAroundASort(sentBefore: Boolean, sortStatus: Int, sortEndsFirst: Boolean) = runTest {
		val sorting = Gate()
		val acting = Gate()
		server.handle(
			sortedHandler(
				"/queue/m/status" to { acting.holding(Stub.json(200, Fixtures.sorted(listOf("acted"), order = "desc"))) },
				Fixtures.OLDEST_HREF to { sorting.holding(Stub.json(sortStatus, Fixtures.sorted(listOf("z", "a"), order = "asc"))) },
			),
		)
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val action = advertisedAction(viewModel.state.value.articles.first(), "update-status")
		val readsBefore = targets("/sample/tab-a").size
		val launchAction = { launch { viewModel.invoke(action) } }
		val launchSort = { launch { viewModel.selectSort(viewModel.sort("Oldest first")) } }

		val jobs = if (sentBefore) {
			listOf(launchAction().also { awaitArrival(acting) }, launchSort().also { awaitArrival(sorting) })
		} else {
			listOf(launchSort().also { awaitArrival(sorting) }, launchAction().also { awaitArrival(acting) }).reversed()
		}
		val (act, sort) = jobs
		if (sortEndsFirst) {
			sorting.release()
			sort.join()
			acting.release()
			act.join()
		} else {
			acting.release()
			act.join()
			sorting.release()
			sort.join()
		}

		val accepted = if (sortStatus == 200) "asc" else "desc"
		val adoptsTheAnswer = sortEndsFirst && sortStatus != 200
		assertEquals(
			if (adoptsTheAnswer) emptyList() else listOf("/sample/tab-a?dir=$accepted"),
			targets("/sample/tab-a").drop(readsBefore),
		)
		assertEquals(
			when {
				adoptsTheAnswer -> listOf("acted")
				sortStatus == 200 -> listOf("z", "a")
				else -> listOf("m", "a")
			},
			viewModel.articleIds,
		)
	}

	@Test
	fun `an action answered during a sort that is accepted owes one read`() {
		actionAroundASort(sentBefore = true, sortStatus = 200, sortEndsFirst = false)
	}

	@Test
	fun `an action sent and answered during a sort that fails owes one read`() {
		actionAroundASort(sentBefore = false, sortStatus = 500, sortEndsFirst = false)
	}

	@Test
	fun `an action sent before a sort and answered after its acceptance owes one read`() {
		actionAroundASort(sentBefore = true, sortStatus = 200, sortEndsFirst = true)
	}

	@Test
	fun `an action sent during a sort and answered after its acceptance owes one read`() {
		actionAroundASort(sentBefore = false, sortStatus = 200, sortEndsFirst = true)
	}

	@Test
	fun `an action answered after a sort that failed is adopted`() {
		actionAroundASort(sentBefore = true, sortStatus = 500, sortEndsFirst = true)
	}

	@Test
	fun `a Home chosen before a sort is still confirmed after it`() = runTest {
		val gate = Gate()
		val home = """, { "rel": ["home"], "href": "/queue" }"""
		val confirmed = Fixtures.collection(listOf(Fixtures.article("h")), extraLinks = home, tabsJson = Fixtures.tabs(), readlistsJson = Fixtures.readlists())
		server.handle(sortedHandler("/queue/home" to { gate.holding(Stub.json(200, confirmed)) }))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()

		val choosing = launch {
			viewModel.invoke(SirenAction(name = "set-home-readlist", href = "/queue/home", method = "POST", title = "Set as Home", type = null, fields = null))
		}
		awaitArrival(gate)
		viewModel.selectSort(viewModel.sort("Oldest first"))
		gate.release()
		choosing.join()

		assertEquals(EnUsTranslations.text(TranslationKey.READLIST_HOME_STATUS, "All"), viewModel.state.value.homeStatus)
		assertEquals(listOf("z", "a"), viewModel.articleIds)
	}

	@Test
	fun `cancelling a sort on the wire leaves the list and no message`() = runTest {
		val gate = Gate()
		server.handle(
			sortedHandler(Fixtures.OLDEST_HREF to { gate.holding(Stub.json(200, Fixtures.sorted(listOf("z", "a"), order = "asc"))) }),
		)
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val before = viewModel.articleIds
		val screenScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val sorting = screenScope.launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(gate)

		screenScope.cancel()
		gate.release()
		sorting.join()

		assertEquals(before, viewModel.articleIds)
		assertEquals(listOf(null, null), listOf(viewModel.state.value.pendingReplacement, viewModel.state.value.replacementFailure))
		assertFalse(viewModel.state.value.isLoading)
	}

	private fun rowPollAroundASort(status: Int, expectedTitle: String) = runTest {
		val polling = Gate()
		val processing = Fixtures.article("m", processingJson = Fixtures.processing("/sample/row"))
		server.handle(
			sortedHandler(
				"/sample/tab-a?dir=desc" to { Stub.json(200, Fixtures.sorted(emptyList(), order = "desc", entitiesJson = listOf(processing))) },
				"/sample/row" to { polling.holding(Stub.json(200, Fixtures.article("m", title = "Ready"))) },
				Fixtures.OLDEST_HREF to {
					Stub.json(status, Fixtures.sorted(emptyList(), order = "asc", entitiesJson = listOf(Fixtures.article("m", title = "Sorted"))))
				},
			),
		)
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val poll = checkNotNull(viewModel.processingRefresh)
		awaitArrival(polling)

		viewModel.selectSort(viewModel.sort("Oldest first"))
		polling.release()
		poll.join()

		assertEquals(listOf(expectedTitle), viewModel.state.value.articles.map { it.title })
	}

	@Test
	fun `a row poll survives a failed sort`() = rowPollAroundASort(status = 500, expectedTitle = "Ready")

	@Test
	fun `a row poll changes nothing after an accepted sort`() = rowPollAroundASort(status = 200, expectedTitle = "Sorted")

	private fun leavingDuringASort(expectedIds: List<String>, leave: suspend (ReadingListViewModel, OfflineReadlistSnapshot) -> Unit) = runTest {
		val gate = Gate()
		server.handle(
			sortedHandler(
				Fixtures.OLDEST_HREF to { gate.holding(Stub.json(200, Fixtures.sorted(listOf("z", "a"), order = "asc"))) },
				"/queue?queue=work" to { Stub.json(200, Fixtures.collection(listOf(Fixtures.article("w1")))) },
			),
		)
		val snapshot = store(folder.newFolder())
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage())
		val viewModel = viewModel(snapshot = snapshot, lastViewed = lastViewed, ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val sort = launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(gate)
		viewModel.refresh()

		leave(viewModel, snapshot)
		val requests = server.records.size
		gate.release()
		sort.join()

		assertEquals(expectedIds, viewModel.articleIds)
		assertEquals("the owed read is dropped", requests, server.records.size)
		assertEquals(null to null, viewModel.state.value.pendingReplacement to viewModel.state.value.replacementFailure)
		assertEquals(null, snapshot.firstPage(Fixtures.OLDEST_HREF))
	}

	@Test
	fun `leaving during a sort leaves nothing of it`() {
		leavingDuringASort(expectedIds = listOf("r")) { viewModel, _ -> viewModel.selectTab("/sample/tab-b?dir=desc") }
		leavingDuringASort(expectedIds = listOf("w1")) { viewModel, _ -> viewModel.select(identity = "/queue?queue=work", href = "/queue?queue=work") }
		leavingDuringASort(expectedIds = listOf("m", "a")) { _, snapshot -> snapshot.purge() }
	}

	@Test
	fun `a list opened during a sort pages and refreshes at once`() = runTest {
		val gate = Gate()
		server.handle(
			sortedHandler(
				Fixtures.OLDEST_HREF to { gate.holding(Stub.json(200, Fixtures.sorted(listOf("z", "a"), order = "asc"))) },
				"/sample/tab-b?dir=desc" to { Stub.json(200, Fixtures.sorted(listOf("r"), order = "desc", next = "/sample/p8", tab = "tab-b")) },
			),
		)
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val sort = launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(gate)

		viewModel.selectTab("/sample/tab-b?dir=desc")
		viewModel.refresh()
		viewModel.loadMore()
		val whileTheOldRequestHangs = viewModel.articleIds to targets("/sample/tab-b").size
		gate.release()
		sort.join()

		assertEquals(listOf("r", "m") to 2, whileTheOldRequestHangs)
	}

	@Test
	fun `a page dropped for a refresh that replaced its list is asked for again`() = runTest {
		val paging = Gate()
		server.handle(sortedHandler("/sample/p7" to { paging.holding(Stub.json(200, Fixtures.sorted(listOf("z"), order = "desc"))) }))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val identity = viewModel.state.value.footerIdentity

		val page = launch { viewModel.loadMore() }
		awaitArrival(paging)
		viewModel.refresh()
		val afterTheRefresh = viewModel.state.value.footerIdentity
		paging.release()
		page.join()

		assertEquals(identity, afterTheRefresh)
		assertEquals(identity.copy(settles = identity.settles + 1), viewModel.state.value.footerIdentity)
	}

	@Test
	fun `a refusal's messages outlast the read owed by a refresh`() = runTest {
		val gate = Gate()
		server.handle(sortedHandler(Fixtures.OLDEST_HREF to { gate.holding(Stub.json(403, Fixtures.accountLockedError())) }))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val sort = launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(gate)
		viewModel.refresh()
		gate.release()
		sort.join()

		assertEquals(1 to 1, viewModel.state.value.messages.size to targets("/sample/tab-a").drop(1).size)
	}

	@Test
	fun `a return to a deep list during a sort owes no read without a new save`() = runTest {
		val gate = Gate()
		server.handle(sortedHandler(Fixtures.OLDEST_HREF to { gate.holding(Stub.json(500, "{}")) }))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		viewModel.loadMore()
		val sort = launch { viewModel.selectSort(viewModel.sort("Oldest first")) }
		awaitArrival(gate)
		viewModel.handleForeground()
		gate.release()
		sort.join()

		assertEquals(listOf("/sample/tab-a?dir=desc"), targets("/sample/tab-a"))
	}

	@Test
	fun `both orders return offline`() = runTest {
		server.handle(sortedHandler())
		val snapshot = store(folder.newFolder())
		val viewModel = viewModel(snapshot = snapshot)
		viewModel.loadIfNeeded()
		viewModel.loadMore()
		viewModel.selectSort(viewModel.sort("Oldest first"))
		assertEquals("Oldest first, 41 Saved Articles", viewModel.state.value.replacementAnnouncement)
		viewModel.loadMore()

		suspend fun stored(tab: String): List<String> {
			val first = checkNotNull(snapshot.firstPage(tab))
			return (first.articles + checkNotNull(snapshot.nextPage(checkNotNull(first.nextHref))).articles).map { it.id }
		}
		assertEquals(listOf("m", "a", "z"), stored("/sample/tab-a?dir=desc"))
		assertEquals(listOf("z", "a", "m"), stored("/sample/tab-a?dir=asc"))
	}

	@Test
	fun `the list can be replaced only while a live page is shown`() = runTest {
		val network = OfflineSwitch()
		server.handle(sortedHandler())
		val viewModel = viewModel(network = network, snapshot = store(folder.newFolder()))
		val before = viewModel.state.value.canReplaceList
		viewModel.loadIfNeeded()
		val live = viewModel.state.value.canReplaceList
		network.down = true
		viewModel.refresh()
		val stored = viewModel.state.value.canReplaceList
		network.down = false
		viewModel.loadMore()

		assertEquals(listOf(false, true, false, true), listOf(before, live, stored, viewModel.state.value.canReplaceList))
		assertEquals(listOf("m", "a", "z"), viewModel.articleIds)
	}

	private val filteredEntry = "/" to { _: Record -> WeekendReadlist.page(WeekendReadlist.FILTERED) }

	@Test
	fun `a filtered page keeps the share destination`() = runTest {
		server.handle(WeekendReadlist(mapOf(filteredEntry)))
		val destinations = ShareTarget(InMemoryReaderChoiceStorage())
		destinations.add(WeekendReadlist.WEEKEND)
		val viewModel = viewModel(shareTarget = destinations)

		viewModel.loadIfNeeded()
		runCurrent()
		val ticked = viewModel.state.value.sharedArticlesDrop
		val kept = destinations.hrefs
		viewModel.toggleSharedArticlesDrop(checkNotNull(ticked?.choice))

		assertEquals(listOf("/"), server.records.map { it.target })
		assertEquals(setOf(WeekendReadlist.WEEKEND) to true, kept to ticked?.showsTick)
		assertEquals(emptySet<String>(), destinations.hrefs)
	}

	@Test
	fun `a destination ticked on a filtered page is plain`() = runTest {
		server.handle(WeekendReadlist(mapOf(filteredEntry)))
		val destinations = ShareTarget(InMemoryReaderChoiceStorage())
		val viewModel = viewModel(shareTarget = destinations)
		viewModel.loadIfNeeded()

		viewModel.toggleSharedArticlesDrop(checkNotNull(viewModel.state.value.sharedArticlesDrop?.choice))

		assertEquals(setOf(WeekendReadlist.WEEKEND), destinations.hrefs)
	}

	@Test
	fun `a renamed share destination is rewritten to its plain address from a filtered page`() = runTest {
		server.handle(WeekendReadlist(mapOf(filteredEntry, "/queue?readlist=old" to { WeekendReadlist.page(WeekendReadlist.WEEKEND) })))
		val destinations = ShareTarget(InMemoryReaderChoiceStorage())
		destinations.add("/queue?readlist=old")
		val viewModel = viewModel(shareTarget = destinations)

		viewModel.loadIfNeeded()
		viewModel.shareTargetReconciliation?.join()

		assertEquals(setOf(WeekendReadlist.WEEKEND), destinations.hrefs)
	}

	@Test
	fun `a switch from a filtered page keeps the filters`() = runTest {
		val gate = Gate()
		val filteredAll = "/queue?find=articles&${WeekendReadlist.FILTERS}"
		server.handle(WeekendReadlist(mapOf(filteredEntry, filteredAll to { gate.holding(WeekendReadlist.page(filteredAll)) })))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val all = viewModel.state.value.readlistMenu.single { it.label == "All" }

		val switch = launch { viewModel.select(identity = all.identity, href = all.href) }
		awaitArrival(gate)
		val label = viewModel.state.value.currentReadlistLabel
		gate.release()
		switch.join()

		assertEquals("All", label)
		assertEquals(listOf("/", filteredAll), server.records.map { it.target })
		assertEquals("All" to listOf("m1", "m2"), viewModel.state.value.currentReadlistLabel to viewModel.articleIds)
	}

	@Test
	fun `a result page stores nothing`() = runTest {
		server.handle(WeekendReadlist(mapOf("/queue?scope=hand-picked" to { WeekendReadlist.page(WeekendReadlist.SEARCHED) })))
		val choices = InMemoryReaderChoiceStorage()
		val files = folder.newFolder()
		val snapshot = OfflineReadlistSnapshot(files, StandardTestDispatcher(testScheduler), now = { Instant.EPOCH }, diagnostics = {})
		val viewModel = viewModel(lastViewed = LastViewedReadlist(choices), snapshot = snapshot)
		fun stored() = files.walk().filter { it.isFile }.associate { it.name to it.readText() }
		viewModel.loadIfNeeded()
		val before = Triple(choices.getString("readingList.lastViewedReadlistHref"), choices.getString("readingList.cachedCurrentTabHref"), stored())

		viewModel.select(identity = "/queue?scope=hand-picked", href = "/queue?scope=hand-picked")
		viewModel.loadMore()
		viewModel.readerStatusChanged()

		assertEquals(listOf("m1", "m2", "m3", "m4"), viewModel.articleIds)
		assertEquals(before, Triple(choices.getString("readingList.lastViewedReadlistHref"), choices.getString("readingList.cachedCurrentTabHref"), stored()))
		assertEquals(WeekendReadlist.WEEKEND to WeekendReadlist.UNREAD, before.first to before.second)
	}

	@Test
	fun `a Home chosen on a filtered page is remembered`() = runTest {
		val setHome = """{ "name": "set-home-readlist", "title": "Set as home", "href": "/queue/home", "method": "POST" }"""
		server.handle(
			WeekendReadlist(
				mapOf(
					"/" to { WeekendReadlist.page(WeekendReadlist.FILTERED, home = "/queue?scope=hand-picked", actions = setHome) },
					"/queue?scope=hand-picked" to { WeekendReadlist.page(WeekendReadlist.FILTERED, home = "/queue?scope=hand-picked", actions = setHome) },
					"/queue/home" to { WeekendReadlist.page(WeekendReadlist.FILTERED) },
				),
			),
		)
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage())
		val viewModel = viewModel(lastViewed = lastViewed)
		viewModel.loadIfNeeded()
		val before = lastViewed.homeHref

		viewModel.invoke(checkNotNull(viewModel.state.value.setHomeAction))

		assertEquals("/queue?scope=hand-picked" to WeekendReadlist.WEEKEND, before to lastViewed.homeHref)
		assertEquals("Weekend is now your home readlist.", viewModel.state.value.homeStatus)
		assertEquals(null to null, lastViewed.href to lastViewed.currentTabHref)
	}

	@Test
	fun `a result page offers no download`() = runTest {
		server.handle(WeekendReadlist(mapOf(filteredEntry, "${WeekendReadlist.READ}&find=articles&${WeekendReadlist.FILTERS}" to { Stub.json(500, "{}") })))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		val onResults = viewModel.state.value.offlineDownloadHref

		viewModel.selectTab(viewModel.state.value.tabs.last().href)
		val afterAFailedTab = viewModel.state.value.offlineDownloadHref
		viewModel.select(identity = "/queue", href = "/queue")

		assertEquals(listOf(null, null, "/queue?status=unread"), listOf(onResults, afterAFailedTab, viewModel.state.value.offlineDownloadHref))
	}

	@Test
	fun `a running download survives a result page`() = runTest {
		server.handle(WeekendReadlist(mapOf("/queue?scope=hand-picked" to { WeekendReadlist.page(WeekendReadlist.SEARCHED) })))
		val download = ScriptedDownload()
		val viewModel = viewModel(downloadUnreadOffline = download::run)
		viewModel.loadIfNeeded()
		viewModel.downloadUnreadOffline()
		runCurrent()

		viewModel.select(identity = "/queue?scope=hand-picked", href = "/queue?scope=hand-picked")
		val duringResults = viewModel.state.value.offlineDownloadStatus
		viewModel.closeOfflineDownload()
		runCurrent()

		assertEquals(OfflineDownloadStatus.Running(OfflineDownloadProgress(completed = 0, total = 0)), duringResults)
		assertNull(viewModel.state.value.offlineDownloadStatus)
	}


	private suspend fun ReadingListViewModel.search(text: String) {
		typeSearch(text)
		submitSearch()
	}

	private val rustHref = "/queue?find=articles&readlist=weekend&status=unread&q=rust"

	@Test
	fun `typing sends nothing`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.typeSearch("rust")

		assertEquals(listOf("/"), server.records.map { it.target })
		assertEquals("rust", viewModel.state.value.searchText)
	}

	@Test
	fun `a search is requested with the server's fields and shows its answer`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.search(" rust ")

		assertEquals(listOf("/", rustHref), server.records.map { it.target })
		assertEquals(listOf("m1", "m2") to "rust", viewModel.articleIds to viewModel.state.value.searchText)
		assertEquals("Clear search", viewModel.state.value.findArticles?.clear?.title)
	}

	@Test
	fun `a long search shows the returned text`() = runTest {
		server.handle(WeekendReadlist(mapOf(rustHref + "x".repeat(300) to { WeekendReadlist.page(WeekendReadlist.SEARCHED) })))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.search("rust" + "x".repeat(300))

		assertEquals("rust", viewModel.state.value.searchText)
	}

	@Test
	fun `a page without the action offers neither control`() = runTest {
		val unusable = WeekendReadlist.findAction(WeekendReadlist.UNREAD).replace("\"href\": \"/queue\"", "\"href\": \"ftp://elsewhere\"")
		server.handle(
			WeekendReadlist(
				mapOf(
					"/" to { WeekendReadlist.page(WeekendReadlist.WEEKEND, actions = "") },
					"/queue" to { WeekendReadlist.page("/queue", actions = unusable) },
				),
			),
		)
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		val without = viewModel.state.value.findAction
		viewModel.search("rust")
		val sent = server.records.size
		viewModel.select(identity = "/queue", href = "/queue")

		assertEquals(listOf(null, 1, null), listOf(without, sent, viewModel.state.value.findAction))
	}

	@Test
	fun `a blank submit clears only an applied search`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.search("  ")
		val withNone = server.records.size
		viewModel.search("rust")
		viewModel.clearSearchText()

		assertEquals(1, withNone)
		assertEquals(listOf(rustHref, WeekendReadlist.UNREAD), server.records.drop(1).map { it.target })
		assertEquals("" to listOf("a1", "a2"), viewModel.state.value.searchText to viewModel.articleIds)
	}

	@Test
	fun `clearing the results follows the clear link`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.clearResults()
		viewModel.search(WeekendReadlist.NOTHING)
		val noMatch = ListBody.of(viewModel.state.value) to viewModel.state.value.replacementAnnouncement

		viewModel.typeSearch("half")
		viewModel.clearResults()

		assertEquals(ListBody.NoMatch("No matching articles") to "No matching articles", noMatch)
		assertEquals(WeekendReadlist.UNREAD, server.records.last().target)
		assertEquals(ListBody.Articles to "", ListBody.of(viewModel.state.value) to viewModel.state.value.searchText)
	}

	@Test
	fun `a timed-out search keeps the typed text`() = runTest {
		server.handle(WeekendReadlist())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.loadIfNeeded()

		network.down = true
		viewModel.search("rust")
		val failed = viewModel.state.value
		network.down = false
		viewModel.retryReplacement()

		assertEquals("rust" to listOf("a1", "a2"), failed.searchText to failed.articles.map { it.id })
		assertEquals(ReplacementSource.Search to false, failed.replacementFailure?.source to failed.isOffline)
		assertEquals(listOf("m1", "m2") to null, viewModel.articleIds to viewModel.state.value.replacementFailure)
	}

	@Test
	fun `a refresh keeps unsent typing`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.search("rust")

		viewModel.typeSearch("rust async")
		viewModel.refresh()
		viewModel.selectSort(viewModel.sort("Oldest first"))
		val kept = viewModel.state.value.searchText

		viewModel.selectTab(viewModel.state.value.tabs.last().href)

		assertEquals("rust async" to "rust", kept to viewModel.state.value.searchText)
	}

	@Test
	fun `clearing text that was never searched sends nothing`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.typeSearch("rust")

		viewModel.clearSearchText()

		assertEquals(1 to "", server.records.size to viewModel.state.value.searchText)
	}

	@Test
	fun `a tab change keeps the search`() = runTest {
		val gate = Gate()
		val read = "${WeekendReadlist.READ}&find=articles&q=rust"
		server.handle(WeekendReadlist(mapOf(read to { gate.holding(WeekendReadlist.page(read)) })))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		viewModel.search("rust")

		val change = launch { viewModel.selectTab(viewModel.state.value.tabs.last().href) }
		awaitArrival(gate)
		val loading = viewModel.state.value
		viewModel.search("other")
		gate.release()
		change.join()

		assertEquals("rust" to false, SearchControl.of(loading)?.text to SearchControl.of(loading)?.isEnabled)
		assertNull(loading.findArticles)
		assertEquals(read, server.records.last().target)
		assertEquals("m1", viewModel.articleIds.first())
	}

	@Test
	fun `a readlist change drops the search`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.search("rust")
		val all = viewModel.state.value.readlistMenu.single { it.label == "All" }

		viewModel.typeSearch("half")
		viewModel.select(identity = all.identity, href = all.href)

		assertEquals("" to null, viewModel.state.value.searchText to viewModel.state.value.findArticles)
		assertEquals("/queue", server.records.last().target)
	}

	@Test
	fun `marking a result read keeps the search`() = runTest {
		val marked = "/queue/m1/status?readlist=weekend&status=unread&find=articles&q=rust"
		server.handle(WeekendReadlist(mapOf(marked to { WeekendReadlist.page(WeekendReadlist.SEARCHED, ids = listOf("m2")) })))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.search("rust")

		viewModel.invoke(viewModel.state.value.articles.first().actions.single())

		assertEquals(listOf("m2") to "rust", viewModel.articleIds to viewModel.state.value.searchText)
		assertEquals("Clear search" to "5 Saved Articles", viewModel.state.value.findArticles?.clear?.title to viewModel.state.value.totalLabel)
		assertEquals(marked, server.records.last().target)
	}

	private suspend fun ReadingListViewModel.tick(field: String, value: String) {
		openFilters()
		toggleFilter(field = field, value = value)
		applyFilters(checkNotNull(state.value.filterDraft))
	}

	private val ReadingListViewModel.filtersTitle: String? get() = FiltersControl.of(state.value, EnUsTranslations)?.title

	@Test
	fun `closing sends nothing`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.openFilters()
		val withoutAPage = viewModel.state.value.filterDraft
		viewModel.loadIfNeeded()

		viewModel.openFilters()
		viewModel.toggleFilter(field = "time", value = "5-10")
		viewModel.closeFilters()
		viewModel.toggleFilter(field = "time", value = "5-10")
		viewModel.openFilters()

		assertNull(withoutAPage)
		assertEquals(0 to 1, viewModel.state.value.filterDraft?.count to server.records.size)
	}

	@Test
	fun `an unchanged draft sends nothing`() = runTest {
		server.handle(WeekendReadlist(mapOf(filteredEntry)))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.openFilters()
		viewModel.toggleFilter(field = "time", value = "under-5")
		viewModel.toggleFilter(field = "time", value = "under-5")
		viewModel.applyFilters(checkNotNull(viewModel.state.value.filterDraft))

		assertEquals(1 to null, server.records.size to viewModel.state.value.filterDraft)
	}

	@Test
	fun `applying the same filters again while they load sends one request`() = runTest {
		val gate = Gate()
		val href = "/queue?find=articles&readlist=weekend&status=unread&time=5-10"
		server.handle(WeekendReadlist(mapOf(href to { gate.holding(WeekendReadlist.page(href)) })))
		val viewModel = viewModel(ioDispatcher = Dispatchers.IO)
		viewModel.loadIfNeeded()
		val first = launch { viewModel.tick(field = "time", value = "5-10") }
		awaitArrival(gate)

		viewModel.openFilters()
		viewModel.applyFilters(checkNotNull(viewModel.state.value.filterDraft))
		gate.release()
		first.join()

		assertEquals(listOf("/", href) to "Filters (1)", server.records.map { it.target } to viewModel.filtersTitle)
	}

	@Test
	fun `apply with nothing left follows clear`() = runTest {
		server.handle(WeekendReadlist(mapOf("/" to { WeekendReadlist.page("${WeekendReadlist.UNREAD}&find=articles&time=5-10") })))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()

		viewModel.tick(field = "time", value = "5-10")

		assertEquals(listOf("/", WeekendReadlist.UNREAD), server.records.map { it.target })
		assertEquals("Filters", viewModel.filtersTitle)
	}

	@Test
	fun `filters keep the applied search and unsent typing`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.search("rust")
		viewModel.typeSearch("rust async")

		viewModel.tick(field = "saved", value = "week")
		val applied = viewModel.filtersTitle
		viewModel.clearFilters()

		assertEquals(listOf("$rustHref&saved=week", "${WeekendReadlist.UNREAD}&find=articles&q=rust"), server.records.drop(2).map { it.target })
		assertEquals("Filters (1)" to "Filters", applied to viewModel.filtersTitle)
		assertEquals("rust async", viewModel.state.value.searchText)
	}

	@Test
	fun `a failed apply keeps count and draft`() = runTest {
		val both = "/queue?find=articles&readlist=weekend&status=unread&time=under-5&time=5-10&saved=week"
		server.handle(WeekendReadlist(mapOf(filteredEntry, both to { Stub.json(500, "{}") })))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.tick(field = "time", value = "5-10")
		viewModel.refresh()

		val title = viewModel.filtersTitle
		viewModel.openFilters()
		val reopened = viewModel.state.value.filterDraft
		viewModel.closeFilters()
		viewModel.selectSort(viewModel.sort("Oldest first"))
		viewModel.openFilters()

		assertEquals(listOf("/", both), server.records.take(2).map { it.target })
		assertEquals("Filters (2)" to mapOf("time" to setOf("under-5", "5-10"), "saved" to setOf("week")), title to reopened?.choices)
		assertEquals(mapOf("time" to setOf("under-5"), "saved" to setOf("week")), viewModel.state.value.filterDraft?.choices)
	}

	@Test
	fun `nothing is searched or filtered while a stored copy is shown`() = runTest {
		server.handle(WeekendReadlist(mapOf(WeekendReadlist.UNREAD to { WeekendReadlist.page(WeekendReadlist.UNREAD) })))
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.loadIfNeeded()
		viewModel.openFilters()
		viewModel.toggleFilter(field = "time", value = "5-10")
		val draft = checkNotNull(viewModel.state.value.filterDraft)
		network.down = true
		viewModel.refresh()
		network.down = false
		val before = server.records.size

		viewModel.applyFilters(draft)
		viewModel.clearFilters()
		viewModel.search("rust")

		assertEquals(before, server.records.size)
	}

	@Test
	fun `a redirected next adds its unseen rows`() = runTest {
		val second = "${WeekendReadlist.SEARCHED}&page=2"
		server.handle(
			WeekendReadlist(
				mapOf(
					"${WeekendReadlist.SEARCHED}&at=2026-12-24T09%3A00%3A00.000Z&page=3" to { Stub.redirect(to = second) },
					second to { WeekendReadlist.page(second, ids = listOf("m4", "m5", "m6"), isLast = true) },
				),
			),
		)
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.search("rust")

		viewModel.loadMore()
		viewModel.loadMore()

		assertEquals(listOf("m1", "m2", "m3", "m4", "m5", "m6") to false, viewModel.articleIds to viewModel.state.value.hasMore)
	}

	@Test
	fun `a page that adds no row still loads its next`() = runTest {
		val second = "${WeekendReadlist.SEARCHED}&at=2026-12-24T09%3A00%3A00.000Z&page=2"
		server.handle(WeekendReadlist(mapOf(second to { WeekendReadlist.page(second, ids = listOf("m1", "m2")) })))
		val viewModel = viewModel()
		viewModel.loadIfNeeded()
		viewModel.search("rust")
		val first = viewModel.state.value.footerIdentity

		viewModel.loadMore()
		val repeated = viewModel.state.value.footerIdentity
		viewModel.loadMore()

		assertEquals(false, first == repeated)
		assertEquals(listOf("m1", "m2", "m5"), viewModel.articleIds)
	}

	private suspend fun ReadingListViewModel.openThreeResultPages() {
		loadIfNeeded()
		search("rust")
		loadMore()
		loadMore()
	}

	@Test
	fun `closing an article keeps three pages`() = runTest {
		server.handle(WeekendReadlist())
		val viewModel = viewModel()
		viewModel.openThreeResultPages()

		viewModel.openReader(viewModel.state.value.articles.last())
		viewModel.closeReader()
		viewModel.handleWebSheetDismissal()

		assertEquals(listOf("m1", "m2", "m3", "m4", "m5"), viewModel.articleIds)
		assertEquals("rust", viewModel.state.value.searchText)
	}

	@Test
	fun `returning deep in results sends nothing`() = runTest {
		server.handle(WeekendReadlist())
		val unseen = UnseenSave(folder.newFolder())
		val viewModel = viewModel(unseenSave = unseen)
		viewModel.openThreeResultPages()
		val before = server.records.size

		viewModel.handleForeground()
		val afterAReturn = server.records.size
		unseen.record()
		viewModel.handleForeground()
		val afterASave = server.records.drop(before).map { it.target }

		assertEquals(before, afterAReturn)
		assertEquals(listOf(WeekendReadlist.SEARCHED), afterASave)
		assertEquals(listOf("m1", "m2"), viewModel.articleIds)
	}

	@Test
	fun `an offline search shows the failure`() = runTest {
		server.handle(WeekendReadlist())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.loadIfNeeded()
		viewModel.refresh()
		network.down = true

		viewModel.search("rust")

		assertEquals(listOf("a1", "a2") to false, viewModel.articleIds to viewModel.state.value.isOffline)
		assertEquals(ReplacementSource.Search, viewModel.state.value.replacementFailure?.source)
	}

	@Test
	fun `an offline relaunch shows the plain list until a live page enables the controls`() = runTest {
		server.handle(WeekendReadlist())
		val network = OfflineSwitch()
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage())
		val snapshot = OfflineReadlistSnapshot(folder.newFolder(), StandardTestDispatcher(testScheduler), now = { Instant.EPOCH }, diagnostics = {})
		val before = viewModel(network = network, lastViewed = lastViewed, snapshot = snapshot)
		before.loadIfNeeded()
		before.selectSort(before.sort("Oldest first"))
		before.refresh()
		before.search("rust")
		network.down = true

		val relaunched = viewModel(network = network, lastViewed = lastViewed, snapshot = snapshot)
		relaunched.loadIfNeeded()
		val offline = relaunched.state.value
		network.down = false
		relaunched.loadMore()

		assertEquals(listOf("a1", "a2") to "Oldest first", offline.articles.map { it.id } to offline.sortChoices.single { it.isCurrent }.label)
		assertEquals(
			listOf(true to false, "" to false),
			listOf(offline.isOffline to SearchControl.of(offline)?.isEnabled, SearchControl.of(offline)?.text to FiltersControl.of(offline, EnUsTranslations)?.isEnabled),
		)
		assertEquals(listOf("a1", "a2", "a3", "a4") to true, relaunched.articleIds to SearchControl.of(relaunched.state.value)?.isEnabled)
	}

	@Test
	fun `a refresh of the no-match screen enables the controls`() = runTest {
		server.handle(WeekendReadlist())
		val network = OfflineSwitch()
		val viewModel = viewModel(network = network)
		viewModel.loadIfNeeded()
		viewModel.search(WeekendReadlist.NOTHING)
		network.down = true
		viewModel.refresh()
		val offline = viewModel.state.value
		network.down = false

		viewModel.refresh()

		assertEquals(ListBody.NoMatch("No matching articles") to false, ListBody.of(offline) to offline.canReplaceList)
		assertEquals(ListBody.NoMatch("No matching articles") to true, ListBody.of(viewModel.state.value) to viewModel.state.value.canReplaceList)
	}

	private val oldestHref = "/queue?readlist=weekend&status=unread&order=asc"

	private fun recreated(holder: SavedListHolder) = SavedListHolder(holder.encoded())

	@Test
	fun `a recreated app shows the same plain list in the order chosen`() = runTest {
		server.handle(WeekendReadlist())
		val holder = SavedListHolder(null)
		val before = viewModel(recorder = holder.recorder())
		before.loadIfNeeded()
		before.selectSort(before.sort("Oldest first"))
		before.placeMoved(firstVisibleKey = "a2", offset = 9)
		val sent = server.records.size

		val after = viewModel(recorder = recreated(holder).recorder())
		after.loadIfNeeded()
		val scroll = after.state.value.restoredScroll
		after.placeRestored()

		assertEquals(listOf(oldestHref), server.records.drop(sent).map { it.target })
		assertEquals("Oldest first", after.state.value.sortChoices.single { it.isCurrent }.label)
		assertEquals(ListScroll(index = 2, offset = 9) to null, scroll to after.state.value.restoredScroll)
	}

	@Test
	fun `a recreated app shows the same results three pages deep`() = runTest {
		server.handle(WeekendReadlist())
		val holder = SavedListHolder(null)
		val before = viewModel(recorder = holder.recorder())
		before.openThreeResultPages()
		before.placeMoved(firstVisibleKey = "m4", offset = 3)
		before.typeSearch("rust async")
		before.openFilters()
		before.toggleFilter(field = "time", value = "5-10")

		val after = viewModel(recorder = recreated(holder).recorder())
		after.loadIfNeeded()

		assertEquals(listOf("m1", "m2", "m3", "m4", "m5"), after.articleIds)
		assertEquals("rust async" to mapOf("time" to setOf("5-10"), "saved" to emptySet<String>()), after.state.value.searchText to after.state.value.filterDraft?.choices)
		assertEquals(ListScroll(index = 4, offset = 3), after.state.value.restoredScroll)
	}

	@Test
	fun `a recreated app opens at the top when the saved article is gone`() = runTest {
		server.handle(WeekendReadlist())
		val holder = SavedListHolder(null)
		val before = viewModel(recorder = holder.recorder())
		before.loadIfNeeded()
		before.placeMoved(firstVisibleKey = "a2", offset = 9)
		server.handle(WeekendReadlist(mapOf(WeekendReadlist.UNREAD to { WeekendReadlist.page(WeekendReadlist.UNREAD, ids = listOf("a1", "a3")) })))

		val after = viewModel(recorder = recreated(holder).recorder())
		after.loadIfNeeded()

		assertEquals(ListScroll(index = 0, offset = 0), after.state.value.restoredScroll)
	}

	@Test
	fun `a search still pending comes back as unsent text`() = runTest {
		val gate = Gate()
		server.handle(WeekendReadlist(mapOf(rustHref to { gate.holding(WeekendReadlist.page(rustHref)) })))
		val holder = SavedListHolder(null)
		val before = viewModel(recorder = holder.recorder(), ioDispatcher = Dispatchers.IO)
		before.loadIfNeeded()
		val search = launch { before.search("rust") }
		awaitArrival(gate)
		val saved = recreated(holder)
		gate.release()
		search.join()

		val after = viewModel(recorder = saved.recorder())
		after.loadIfNeeded()

		assertEquals(listOf("a1", "a2") to "rust", after.articleIds to after.state.value.searchText)
	}

	@Test
	fun `a refusal drops the record`() = runTest {
		server.handle(WeekendReadlist())
		val holder = SavedListHolder(null)
		val before = viewModel(recorder = holder.recorder())
		before.loadIfNeeded()
		before.search("rust")
		server.handle(WeekendReadlist(mapOf(WeekendReadlist.SEARCHED to { Stub.json(404, "{}") })))
		val sent = server.records.size

		val refused = recreated(holder)
		val after = viewModel(recorder = refused.recorder())
		after.loadIfNeeded()
		val again = viewModel(recorder = recreated(refused).recorder())
		again.loadIfNeeded()

		assertEquals(listOf(WeekendReadlist.SEARCHED, "/", WeekendReadlist.UNREAD), server.records.drop(sent).map { it.target })
		assertEquals(listOf("a1", "a2") to listOf("a1", "a2"), after.articleIds to again.articleIds)
	}

	@Test
	fun `a saved href that names no tab launches at home`() = runTest {
		server.handle(WeekendReadlist())
		val holder = SavedListHolder(null)
		viewModel(recorder = holder.recorder()).loadIfNeeded()
		server.handle(WeekendReadlist(mapOf(WeekendReadlist.UNREAD to { Stub.json(200, """{ "class": ["collection"], "properties": {}, "entities": [] }""") })))
		val sent = server.records.size

		viewModel(recorder = recreated(holder).recorder()).loadIfNeeded()

		assertEquals(listOf(WeekendReadlist.UNREAD, "/"), server.records.drop(sent).map { it.target })
	}

	@Test
	fun `a lost connection shows the stored launch page and keeps the record`() = runTest {
		server.handle(WeekendReadlist())
		val network = OfflineSwitch()
		val lastViewed = LastViewedReadlist(InMemoryReaderChoiceStorage())
		val snapshot = OfflineReadlistSnapshot(folder.newFolder(), StandardTestDispatcher(testScheduler), now = { Instant.EPOCH }, diagnostics = {})
		val holder = SavedListHolder(null)
		val before = viewModel(network = network, lastViewed = lastViewed, snapshot = snapshot, recorder = holder.recorder())
		before.loadIfNeeded()
		before.search("rust")
		val saved = holder.encoded()
		network.down = true

		val stored = recreated(holder)
		val after = viewModel(network = network, lastViewed = lastViewed, snapshot = snapshot, recorder = stored.recorder())
		after.loadIfNeeded()
		val nothingStored = recreated(holder)
		val empty = viewModel(network = network, recorder = nothingStored.recorder())
		empty.loadIfNeeded()

		assertEquals(listOf("a1", "a2") to false, after.articleIds to SearchControl.of(after.state.value)?.isEnabled)
		assertEquals(emptyList<String>() to true, empty.articleIds to empty.state.value.isOffline)
		assertEquals(listOf(saved, saved), listOf(stored.encoded(), nothingStored.encoded()))
	}

	@Test
	fun `a recreated app whose session ended signs out`() = runTest {
		server.handle(WeekendReadlist())
		val holder = SavedListHolder(null)
		viewModel(recorder = holder.recorder()).loadIfNeeded()
		var signOuts = 0
		val sent = server.records.size

		viewModel(store = TokenStore(RecordingTokenStorage()), recorder = recreated(holder).recorder(), onSessionExpired = { signOuts += 1 }).loadIfNeeded()

		assertEquals(1 to sent, signOuts to server.records.size)
	}

	@Test
	fun `an open article reopens only when it came back`() = runTest {
		server.handle(WeekendReadlist())
		val holder = SavedListHolder(null)
		val before = viewModel(recorder = holder.recorder())
		before.loadIfNeeded()
		before.openReader(before.state.value.articles.last())
		val opened = recreated(holder)
		val openedAgain = recreated(holder)
		before.closeReader()
		val closed = recreated(holder)

		val present = viewModel(recorder = opened.recorder())
		present.loadIfNeeded()
		val afterClosing = viewModel(recorder = closed.recorder())
		afterClosing.loadIfNeeded()
		server.handle(WeekendReadlist(mapOf(WeekendReadlist.UNREAD to { WeekendReadlist.page(WeekendReadlist.UNREAD, ids = listOf("a1")) })))
		val absent = viewModel(recorder = openedAgain.recorder())
		absent.loadIfNeeded()

		assertEquals(listOf("a2", null, null), listOf(present, afterClosing, absent).map { it.state.value.readerPresentation?.articleId })
	}

	@Test
	fun `signing out empties the record`() = runTest {
		val gate = Gate()
		server.handle(WeekendReadlist(mapOf(rustHref to { gate.holding(WeekendReadlist.page(rustHref)) })))
		val holder = SavedListHolder(null)
		val before = viewModel(recorder = holder.recorder(), ioDispatcher = Dispatchers.IO)
		before.loadIfNeeded()
		val search = launch { before.search("rust") }
		awaitArrival(gate)
		holder.clear()
		gate.release()
		search.join()
		val sent = server.records.size

		val next = viewModel(recorder = holder.recorder())
		next.loadIfNeeded()

		assertEquals(listOf("m1", "m2"), before.articleIds)
		assertEquals(listOf("/") to "", server.records.drop(sent).map { it.target } to next.state.value.searchText)
	}

	@Test
	fun `cancelling the load of a saved list keeps the record`() = runTest {
		val gate = Gate()
		server.handle(WeekendReadlist())
		val holder = SavedListHolder(null)
		viewModel(recorder = holder.recorder()).loadIfNeeded()
		server.handle(WeekendReadlist(mapOf(WeekendReadlist.UNREAD to { gate.holding(WeekendReadlist.page(WeekendReadlist.UNREAD)) })))
		val again = recreated(holder)
		val after = viewModel(recorder = again.recorder(), ioDispatcher = Dispatchers.IO)
		val screenScope = CoroutineScope(StandardTestDispatcher(testScheduler))
		val load = screenScope.launch { after.loadIfNeeded() }
		awaitArrival(gate)

		screenScope.cancel()
		gate.release()
		load.join()

		assertEquals(holder.encoded() to emptyList<String>(), again.encoded() to after.articleIds)
		assertNull(after.state.value.errorText)
	}

	@Test
	fun `leaving while the saved list loads shows only the readlist chosen`() = runTest {
		for (answer in listOf(WeekendReadlist.page(WeekendReadlist.UNREAD), Stub.json(500, "{}"))) {
			val gate = Gate()
			server.handle(WeekendReadlist())
			val holder = SavedListHolder(null)
			viewModel(recorder = holder.recorder()).loadIfNeeded()
			server.handle(WeekendReadlist(mapOf(WeekendReadlist.UNREAD to { gate.holding(answer) })))
			val after = viewModel(recorder = recreated(holder).recorder(), ioDispatcher = Dispatchers.IO)
			val load = launch { after.loadIfNeeded() }
			awaitArrival(gate)

			after.select(identity = "/queue", href = "/queue")
			gate.release()
			load.join()

			assertEquals("/queue" to null, after.state.value.selectedReadlistHref to after.state.value.restoredScroll)
		}
	}

	private object Fixtures {
		const val LOCKED_MESSAGE = "Your account is locked because your email was never verified. " +
			"Email <a href='mailto:readplace+verification@readplace.com'>readplace+verification@readplace.com</a> to restore access."

		const val COUNTING_ESTIMATE = """{ "kind": "counting", "seconds": 100 }"""

		fun processing(href: String, afterSeconds: Int = 3, estimateJson: String? = COUNTING_ESTIMATE): String {
			val estimate = if (estimateJson == null) "" else """"estimate": $estimateJson, """
			return """{ "label": "Processing", $estimate"refresh": { "href": "$href", "afterSeconds": $afterSeconds } }"""
		}

		fun article(
			id: String = "a1",
			url: String = "https://example.com/post",
			title: String = "A Title",
			processingJson: String? = null,
			contentVersion: String? = null,
			contentState: String = if (processingJson == null) "available" else "processing",
		): String =
			"""
				{
					"class": ["article"],
					"rel": ["item"],
					"properties": {
						"id": "$id",
						"url": "$url",
						"title": "$title",
						"siteName": "Example",
						"excerpt": "An excerpt.",
						"imageUrl": "https://example.com/img.png",
						"readTime": { "value": "6", "label": "~6 min read" },
						"status": "unread",
						"savedAt": "2026-05-30T10:00:00.000Z",
						"readAt": null${if (processingJson != null) ", \"processing\": $processingJson" else ""}${if (contentVersion != null) ", \"contentVersion\": \"$contentVersion\"" else ""}, "contentState": "$contentState"
					},
					"links": [{ "rel": ["read"], "href": "/queue/$id/view" }],
					"actions": [
						{ "name": "delete", "href": "/queue/$id/delete", "method": "POST" },
						{ "name": "update-status", "href": "/queue/$id/status", "method": "POST", "type": "application/x-www-form-urlencoded", "fields": [{ "name": "status", "type": "text", "value": "read" }] }
					]
				}
			"""

		/** The collection-level actions a healthy `/queue` advertises (URL-only save,
		 * HTML save, file save, search), each carrying the server's `title` label. */
		const val COLLECTION_ACTIONS = """
			{ "name": "save-article", "title": "Save a link", "href": "/queue", "method": "POST", "type": "application/json", "fields": [{ "name": "url", "type": "url" }] },
			{ "name": "save-content", "title": "Save a file", "href": "/queue/save-content", "method": "POST", "type": "multipart/form-data", "fields": [{ "name": "url", "type": "url" }, { "name": "content", "type": "file" }, { "name": "mediaType", "type": "text" }, { "name": "title", "type": "text" }] },
			{ "name": "search", "title": "Search", "href": "/queue", "method": "GET", "fields": [{ "name": "status", "type": "text" }, { "name": "order", "type": "text" }, { "name": "page", "type": "number" }, { "name": "url", "type": "url" }] }
		"""

		fun collection(
			entitiesJson: List<String>,
			extraLinks: String = "",
			page: Int = 1,
			total: Int = 1,
			actionsJson: String = COLLECTION_ACTIONS,
			appearance: String? = null,
			tabsJson: String? = null,
			readlistsJson: String? = null,
			propertiesJson: String? = null,
		): String {
			val appearanceProperty = if (appearance != null) ", \"appearance\": \"$appearance\"" else ""
			val tabsProperty = if (tabsJson != null) ", \"tabs\": [$tabsJson]" else ""
			val readlistsProperty = if (readlistsJson != null) ", \"readlists\": [$readlistsJson]" else ""
			return """
				{
					"class": ["collection", "articles"],
					"properties": { "total": $total, "page": $page, "pageSize": 20$appearanceProperty$tabsProperty$readlistsProperty${propertiesJson?.let { ", $it" }.orEmpty()} },
					"entities": [${entitiesJson.joinToString(",\n")}],
					"links": [
						{ "rel": ["self"], "href": "/queue?page=$page" },
						{ "rel": ["root"], "href": "/queue" }$extraLinks
					],
					"actions": [$actionsJson]
				}
			"""
		}

		/** Two tabs whose first ("To Read") is the landing tab a shared article
		 * arrives on. [currentLabel] names which tab the server marks `current`; the
		 * hrefs hang off [queue] so a readlist's tabs resolve under that readlist. */
		fun tabs(currentLabel: String = "To Read", queue: String = "/queue"): String {
			fun rel(label: String) = if (label == currentLabel) "current" else "tab"
			return """
				{ "label": "To Read", "rel": "${rel("To Read")}", "href": "$queue" },
				{ "label": "Read", "rel": "${rel("Read")}", "href": "$queue?status=read" }
			"""
		}

		/** The status tabs the To Read / Read control renders, hrefs keyed by status;
		 * [current] ("unread"/"read") is the status the server marks `current`. Kept
		 * distinct from [tabs] (queue-keyed) so the tab-switching suite asserts the
		 * status-scheme hrefs its stubs answer. */
		fun statusTabs(current: String): String {
			fun rel(status: String): String = if (status == current) "current" else "tab"
			return """
				{ "label": "To Read", "rel": "${rel("unread")}", "href": "/queue?status=unread" },
				{ "label": "Read", "rel": "${rel("read")}", "href": "/queue?status=read" }
			"""
		}

		const val NEWEST_HREF = "/sample/r9"
		const val OLDEST_HREF = "/sample/r8?part=one&part=two&key=a%2Fb"

		fun sorted(
			ids: List<String>,
			order: String,
			next: String? = null,
			entitiesJson: List<String> = ids.map { article(it) },
			readlistsJson: String? = null,
			actionsJson: String = COLLECTION_ACTIONS,
			tab: String = "tab-a",
		): String {
			fun rel(value: String) = if (value == order) "current" else "sort"
			return collection(
				entitiesJson,
				extraLinks = next?.let { """, { "rel": ["next"], "href": "$it" }""" }.orEmpty(),
				actionsJson = actionsJson,
				tabsJson = """
					{ "label": "To Read", "rel": "${if (tab == "tab-a") "current" else "tab"}", "href": "/sample/tab-a?dir=$order" },
					{ "label": "Read", "rel": "${if (tab == "tab-b") "current" else "tab"}", "href": "/sample/tab-b?dir=$order" }
				""",
				readlistsJson = readlistsJson,
				propertiesJson = """
					"total": { "label": "41 Saved Articles" },
					"sort": [
						{ "label": "Oldest first", "rel": "${rel("asc")}", "order": "asc", "href": "$OLDEST_HREF" },
						{ "label": "Newest first", "rel": "${rel("desc")}", "order": "desc", "href": "$NEWEST_HREF" }
					]
				""",
			)
		}

		fun readArticle(id: String): String =
			"""
				{
					"class": ["article"],
					"rel": ["item"],
					"properties": { "id": "$id", "url": "https://example.com/$id", "status": "read", "isRead": true },
					"links": [{ "rel": ["read"], "href": "/queue/$id/view" }],
					"actions": [
						{ "name": "update-status", "title": "Mark as unread", "href": "/queue/$id/status?status=read", "method": "POST", "type": "application/x-www-form-urlencoded", "fields": [{ "name": "status", "type": "text", "value": "unread" }] }
					]
				}
			"""

		/** Mainline "All" (at the root) plus "Work"; [current] is the href the server
		 * marks the current readlist. */
		fun readlists(current: String = "/queue"): String {
			fun rel(href: String) = if (href == current) "current" else "readlist"
			return """
				{ "label": "All", "rel": "${rel("/queue")}", "href": "/queue" },
				{ "label": "Work", "rel": "${rel("/queue?queue=work")}", "href": "/queue?queue=work" }
			"""
		}

		fun sirenError(code: String, message: String): String =
			"""{ "class": ["error"], "properties": { "code": "$code", "message": "$message" } }"""

		/** The refusal the server returns on a write it won't allow (e.g. a locked
		 * account): server-authored messages for the client to render, and
		 * deliberately no code and no action. Single-quoted HTML keeps the fixture
		 * valid JSON. */
		fun accountLockedError(): String =
			"""{ "class": ["error"], "properties": { "messages": [{ "type": "warning", "content": { "type": "text/html", "body": "$LOCKED_MESSAGE" } }] } }"""
	}


	private fun MediaUploadStore.saved(): MediaUploadRecord {
		val record = create(uri = "content://files/talk", fileName = "talk.mp3", byteLength = 10, readlists = emptySet(), now = 0)
		return checkNotNull(update(record.id) { it.copy(phase = MediaUploadPhase.DONE, scheduled = true) })
	}

	@Test
	fun `an upload that is saved with the app open reloads the list once`() = runTest {
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val uploads = MediaUploadStore(folder.newFolder())
		val viewModel = viewModel(uploads = uploads)
		viewModel.refresh()
		val running = uploads.create(uri = "content://files/talk", fileName = "talk.mp3", byteLength = 10, readlists = emptySet(), now = 0)
		runCurrent()
		assertEquals(1, firstPageReads())

		uploads.update(running.id) { it.copy(phase = MediaUploadPhase.DONE) }
		runCurrent()
		uploads.update(running.id) { it.copy(scheduled = true) }
		runCurrent()

		assertEquals("the saved upload re-reads the first page once, however often its record changes", 2, firstPageReads())
		assertEquals(listOf(MediaUploadLine.Saved(running.id, "talk.mp3", "Saved", open = null)), viewModel.state.value.mediaUploads)
	}

	@Test
	fun `an upload already saved when the list opens does not reload it again`() = runTest {
		server.handle(markReadHandler { Stub.redirect(to = "/queue") })
		val uploads = MediaUploadStore(folder.newFolder())
		uploads.saved()
		val viewModel = viewModel(uploads = uploads)
		viewModel.refresh()
		runCurrent()

		assertEquals(1, firstPageReads())
		assertEquals(1, viewModel.state.value.mediaUploads.size)
	}

	@Test
	fun `a failed upload is still shown after a restart until it is dismissed`() = runTest {
		val directory = folder.newFolder()
		val before = MediaUploadStore(directory)
		val record = before.create(uri = "content://files/talk", fileName = "talk.mp3", byteLength = 10, readlists = emptySet(), now = 0)
		before.update(record.id) {
			it.copy(phase = MediaUploadPhase.FAILED, failure = MediaUploadFailure.FILE_UNREADABLE)
		}
		val after = MediaUploadStore(directory)
		val viewModel = viewModel(uploads = after)
		runCurrent()
		assertEquals(listOf(record.id), viewModel.state.value.mediaUploads.map { it.id })

		viewModel.dismissUpload(record.id)
		runCurrent()

		assertEquals(emptyList<MediaUploadLine>(), viewModel.state.value.mediaUploads)
		assertTrue(MediaUploadStore(directory).records.isEmpty())
	}

	@Test
	fun `Try again hands the upload to the retry`() = runTest {
		val retried = mutableListOf<MediaUploadId>()
		val viewModel = viewModel(retryUpload = { retried += it })

		viewModel.tryUploadAgain(MediaUploadId("u1"))

		assertEquals(listOf(MediaUploadId("u1")), retried)
	}

	private companion object {
		const val CREATE_SESSION = """{ "name": "create-session", "href": "/custom/session", "method": "POST" }"""
		const val NEXT_LINK = """, { "rel": ["next"], "href": "/queue?page=2" }"""
		const val PAGE_3_LINK = """, { "rel": ["next"], "href": "/queue?page=3" }"""
		const val UNREAD_NEXT = """, { "rel": ["next"], "href": "/queue?status=unread&page=2" }"""
		const val READ_NEXT = """, { "rel": ["next"], "href": "/queue?status=read&page=2" }"""
		const val READER_A = "https://readplace.com/read/a?platform=android"
		const val READER_B = "https://readplace.com/read/b?platform=android"
		val ARTICLE_A = ReaderPresentation(readerUrl = READER_A, articleId = "a", purpose = ReaderSheetPurpose.Article)
		val ARTICLE_B = ReaderPresentation(readerUrl = READER_B, articleId = "b", purpose = ReaderSheetPurpose.Article)
	}

	@Test
	fun `a saved upload's link opens in the sheet as its item and takes the row away`() = runTest {
		val uploads = MediaUploadStore(folder.newFolder())
		val saved = uploads.saved()
		val viewModel = viewModel(uploads = uploads)
		val link = SirenLink(rel = listOf("related"), href = "/queue/abc/view", title = "Open it")

		viewModel.openUploadedItem(saved.id, link)

		val presentation = checkNotNull(viewModel.state.value.readerPresentation)
		assertEquals("${server.baseUrl}/queue/abc/view?shell=app", presentation.readerUrl)
		assertEquals(ReaderSheetPurpose.UploadedItem, presentation.purpose)
		assertNull(presentation.articleId)
		assertEquals(
			ReaderNavigationDecision.Allow,
			presentation.decideNavigation(presentation.readerUrl, true, false, false, null),
		)
		assertTrue(uploads.records.isEmpty())
	}

	@Test
	fun `the add sheet offers a file upload only when the collection carries the upload link`() = runTest {
		for ((links, offered) in listOf(""", { "rel": ["upload"], "href": "/upload" }""" to true, "" to false)) {
			server.handle { Stub.json(200, Fixtures.collection(listOf(Fixtures.article("a1")), extraLinks = links)) }
			val viewModel = viewModel()
			assertFalse("nothing is offered before the collection has loaded", viewModel.state.value.offersFileUpload)

			viewModel.refresh()

			assertEquals(offered, viewModel.state.value.offersFileUpload)
		}
	}
}

package com.readplace.android.app

import com.readplace.android.core.Affordance
import com.readplace.android.core.ApiError
import com.readplace.android.core.AppConfig
import com.readplace.android.core.Article
import com.readplace.android.core.ArticleProcessing
import com.readplace.android.core.DownloadedVersions
import com.readplace.android.core.FilterDraft
import com.readplace.android.core.FindArticles
import com.readplace.android.app.UploadRecoveryNavigation.isSameOriginAs
import com.readplace.android.core.Href
import com.readplace.android.core.LastViewedReadlist
import com.readplace.android.core.OfflineDownloadManifest
import com.readplace.android.core.OfflineDownloadRun
import com.readplace.android.core.OfflineReaderCopy
import com.readplace.android.core.OfflineReaderPages
import com.readplace.android.core.OfflineReading
import com.readplace.android.core.OfflineReadlistSnapshot
import com.readplace.android.core.Readlist
import com.readplace.android.core.ReadlistDestination
import com.readplace.android.core.ReadlistPage
import com.readplace.android.core.ReadlistQuery
import com.readplace.android.core.ReadlistSort
import com.readplace.android.core.SavedList
import com.readplace.android.core.SavedListRecorder
import com.readplace.android.core.SavedPlace
import com.readplace.android.core.SortChoice
import com.readplace.android.core.ReadlistTab
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.ServerMessage
import com.readplace.android.core.ShareTarget
import com.readplace.android.core.SharedArticlesDrop
import com.readplace.android.core.SirenAction
import com.readplace.android.core.SirenLink
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.UnseenSave
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadSnapshot
import com.readplace.android.core.media.MediaUploadStore
import com.readplace.android.core.messageOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.net.URI
import java.time.Instant

/**
 * Everything the reading list renders, published as one value through
 * [ReadingListViewModel.state].
 */
data class ReadingListState(
	val articles: List<Article> = emptyList(),
	val isLoading: Boolean = false,
	val hasMore: Boolean = false,
	val holdsPage: Boolean = false,
	val showsStoredCopy: Boolean = false,
	val totalLabel: String? = null,
	val sortChoices: List<SortChoice> = emptyList(),
	val findAction: SirenAction? = null,
	val findArticles: FindArticles? = null,
	val searchText: String = "",
	val isSearchTextEdited: Boolean = false,
	val filterDraft: FilterDraft? = null,
	val unappliedChoices: Map<String, Set<String>>? = null,
	val pendingReplacement: ListReplacement? = null,
	val replacementFailure: ListReplacement? = null,
	val acceptedReplacements: Int = 0,
	val replacementAnnouncement: String? = null,
	val restoredScroll: ListScroll? = null,
	val footerIdentity: FooterIdentity = FooterIdentity(nextHref = null, settles = 0),
	val errorText: String? = null,
	val offlineDownloadFailureText: String? = null,
	val warningText: String? = null,
	/** Server-authored messages surfaced to the UI (e.g. a locked-account refusal),
	 * rendered generically — the client owns no per-feature knowledge of them. */
	val messages: List<ServerMessage> = emptyList(),
	/** Set when a readable row is tapped, or when a navigable collection link is
	 * invoked; drives the reader/web sheet. The session cookie is minted inside
	 * the sheet, so the sheet opens without waiting. */
	val readerPresentation: ReaderPresentation? = null,
	val appearance: String? = null,
	val readlistHint: ReadlistHintContent? = null,
	/** The collection-level controls the toolbar renders. The server's own collection
	 * affordances are looped (each presentable one becomes a control), and the
	 * client-side add (+) control that opens the Share help is always present — it is
	 * injected by the client and kept canonical, so any add-links-help the server
	 * also advertises is deduped rather than rendered as a second +. */
	val collectionAffordances: List<Affordance>,
	/** The reader's sibling readlists, in server order. More than one earns the
	 * switcher. */
	val readlists: List<Readlist> = emptyList(),
	val filingReadlists: List<Readlist> = readlists,
	/** The readlist the list is showing — the server's confirmed current one, or the
	 * one the reader just tapped while its load is pending. */
	val selectedReadlistHref: String? = null,
	/** The status tabs the current collection advertised. Tracked for the drop-row
	 * gate and reload target; no tab control is rendered today. */
	val tabs: List<ReadlistTab> = emptyList(),
	val tabsHoldResults: Boolean = false,
	val selectedTabHref: String? = null,
	/** The mainline readlist's href (the collection's `root` link). Null when the
	 * server advertised none, in which case no readlist is treated as mainline. */
	val rootHref: String? = null,
	val homeHref: String? = null,
	val setHomeAction: SirenAction? = null,
	val homeStatus: String? = null,
	/** The extra readlists the reader chose as share destinations, mirrored from the
	 * persisted choice so the menu badges and drop row reflect it without a fetch. */
	val shareTargetHrefs: Set<String> = emptySet(),
	val processingReceivedAt: Map<String, Instant> = emptyMap(),
	val downloadedVersions: DownloadedVersions = DownloadedVersions(emptyMap()),
	val isOffline: Boolean = false,
	val offersFileUpload: Boolean = false,
	val offlineDownload: OfflineDownloadProgress? = null,
	val interruptedOfflineDownload: OfflineDownloadRun? = null,
	val mediaUploads: List<MediaUploadLine> = emptyList(),
	val readerBaseUrl: String,
) {
	val canReplaceList: Boolean get() = holdsPage && !isOffline

	val offlineDownloadHref: String? get() = if (tabsHoldResults) null else tabs.firstOrNull()?.href

	val offlineDownloadStatus: OfflineDownloadStatus?
		get() = when {
			offlineDownload != null -> OfflineDownloadStatus.Running(offlineDownload)
			offlineDownloadHref == null -> null
			else -> interruptedOfflineDownload?.let { OfflineDownloadStatus.Resumable(it) }
		}

	fun isAvailableOffline(article: Article, now: Instant): Boolean {
		if (!article.isReadyToRead) return false
		val readerUrl = article.readHref?.let { ReaderRequest.url(it, readerBaseUrl) } ?: return false
		return downloadedVersions.isCurrent(readerUrl = readerUrl, contentVersion = article.contentVersion, now = now)
	}

	/** A switcher is offered only when the reader has more than one readlist. */
	val offersReadlistSwitching: Boolean get() = readlists.size > 1

	/** The label of the readlist on screen, for the subtitle, or null before one has
	 * loaded. */
	private val currentReadlist: Readlist? get() = readlists.firstOrNull { it.matches(listOfNotNull(selectedReadlistHref)) }
	val currentReadlistLabel: String? get() = currentReadlist?.label
	val currentReadlistDescription: String? get() = currentReadlist?.description
	val settingsDestinations: List<ReadlistDestination>
		get() = currentReadlist?.takeUnless { isOffline }
			?.let { listOfNotNull(it.preferences, it.integrations, it.createReadlist) }
			.orEmpty()

	/** The switcher menu, built only from advertised readlists — a stale stored share
	 * destination the server no longer lists produces no item. */
	val readlistMenu: List<ReadlistMenuItem> get() =
		ReadlistMenuItem.items(
			readlists = readlists,
			selectedHref = selectedReadlistHref,
			mainlineHref = rootHref,
			homeHref = homeHref,
			shareTargetHrefs = shareTargetHrefs,
		)

	/** The shared-articles-drop row, shown above the list only when switching is
	 * offered, the collection landed on its first advertised tab (where a shared
	 * article would arrive), and a current readlist exists. Null otherwise, including
	 * before any collection has loaded and on a readlist with no advertised tabs. */
	val sharedArticlesDrop: SharedArticlesDrop? get() {
		if (!offersReadlistSwitching) return null
		val landing = tabs.firstOrNull()?.href ?: return null
		if (landing != selectedTabHref) return null
		val readlist = filingReadlists.firstOrNull { it.matches(listOfNotNull(selectedReadlistHref)) } ?: return null
		return SharedArticlesDrop.of(readlist, mainlineHref = rootHref, tickedHrefs = shareTargetHrefs)
	}
}

data class ReadlistHintContent(val text: String, val linkLabel: String, val url: String)

/**
 * What the in-app web sheet needs to present a server URL: the resolved URL and,
 * for a reader opened from a row, that row's id. A navigable collection link
 * (e.g. `save`) carries no row, so `articleId` is null. [id] keys the sheet; it
 * falls back to the URL so a row-less sheet is still uniquely presentable.
 */
data class ReaderPresentation(
	val readerUrl: String,
	val articleId: String?,
	val purpose: ReaderSheetPurpose,
) {
	val id: String get() = articleId ?: readerUrl

	fun decideNavigation(
		url: String,
		isMainFrame: Boolean,
		isLinkActivated: Boolean,
		isRedirect: Boolean,
		currentUrl: String?,
	): ReaderNavigationDecision =
		when (purpose) {
			ReaderSheetPurpose.UploadRecovery -> UploadRecoveryNavigation.decide(
				start = readerUrl,
				url = url,
				isMainFrame = isMainFrame,
				isLinkActivated = isLinkActivated,
				currentUrl = currentUrl,
			)
			ReaderSheetPurpose.Settings -> SettingsNavigation.decide(
				start = readerUrl,
				url = url,
				isMainFrame = isMainFrame,
				isLinkActivated = isLinkActivated && !isRedirect,
				currentUrl = currentUrl,
			)
			ReaderSheetPurpose.Article, ReaderSheetPurpose.Page, ReaderSheetPurpose.UploadedItem ->
				ReaderNavigation.decide(url = url, isLinkActivated = isLinkActivated, currentUrl = currentUrl)
		}
}

sealed interface ReaderSheetPurpose {
	data object Article : ReaderSheetPurpose

	data object Page : ReaderSheetPurpose

	data object UploadRecovery : ReaderSheetPurpose

	data object Settings : ReaderSheetPurpose

	data object UploadedItem : ReaderSheetPurpose
}

/**
 * Main-thread confined by contract, the way its iOS twin is by `@MainActor`:
 * every method is called from the UI, so the in-flight guards and the read
 * sequence below are check-then-act safe without a lock.
 */
class ReadingListViewModel(
	private val api: ReadplaceApi,
	private val snapshot: OfflineReadlistSnapshot,
	private val unseenSave: UnseenSave,
	private val lastViewed: LastViewedReadlist,
	private val shareTarget: ShareTarget,
	private val healBlockedArticle: suspend (url: String) -> HealBlockedOutcome,
	private val healArticleAutomatically: suspend (url: String) -> HealBlockedOutcome,
	private val automaticCaptureAttempts: AutomaticCaptureAttempts,
	private val reportAutomaticCaptureFailure: (String) -> Unit,
	private val drainUploadJobs: suspend () -> Unit,
	private val uploads: MediaUploadStore,
	private val retryUpload: (MediaUploadId) -> Unit,
	private val downloadUnreadOffline: suspend (OfflineDownloadRequest, (OfflineDownloadProgress) -> Unit) -> OfflineDownloadOutcome,
	private val manifest: OfflineDownloadManifest,
	private val onSessionExpired: () -> Unit,
	private val now: () -> Instant,
	private val reportProcessingRefreshFailure: (String) -> Unit,
	private val readerCopy: OfflineReaderCopy,
	private val readerPages: OfflineReaderPages,
	private val translations: Translations,
	private val recorder: SavedListRecorder,
	private val scope: CoroutineScope,
) {
	private val addLinksHelp: Affordance = checkNotNull(
		Affordance.of(
			SirenLink(rel = listOf("add-links-help"), href = AppConfig.ADD_LINKS_HELP_PATH, title = translations.text(TranslationKey.READLIST_ADD_LINKS_HELP)),
		),
	)
	private val states = MutableStateFlow(ReadingListState(collectionAffordances = listOf(addLinksHelp), readerBaseUrl = api.baseUrl))
	val state: StateFlow<ReadingListState> = states.asStateFlow()

	private val reloadedUploads: MutableSet<MediaUploadId> =
		uploads.records.filter { it.phase == MediaUploadPhase.DONE }.mapTo(mutableSetOf()) { it.id }

	init {
		scope.launch { uploads.snapshots.collect(::showUploads) }
		scope.launch {
			readerPages.load()
			readerPages.versions.collect { versions -> mutate { it.copy(downloadedVersions = versions) } }
		}
	}

	/**
	 * The "add links via Share" help page the reading list's + control opens in a
	 * webview. A client-owned path resolved against the API base — the client holds
	 * it itself rather than reading it from the server's add-links-help link — so the
	 * + control works before (and regardless of) a readlist load. It carries the
	 * app-shell marker so the server renders the page chromeless with a "← Back to
	 * readlist" deep link, the same way the account page does inside this sheet.
	 */
	val addLinksHelpUrl: String =
		// Append the same app-shell marker `open(link)` puts on the account href, so
		// the help page is served chromeless with a deep-link back to the native list.
		Href.appending(
			checkNotNull(Href.resolve(AppConfig.ADD_LINKS_HELP_PATH, api.baseUrl)),
			AppConfig.APP_SHELL_QUERY_NAME,
			AppConfig.APP_SHELL_QUERY_VALUE,
		)

	private var nextHref: String? = null

	/** The href the list reloads (refresh, reader-status, foreground, sheet
	 * dismissal): the current tab of the selected readlist, or null for the entry
	 * point. The server's advertised current tab updates it; a readlist switch resets
	 * it to the tapped href until the response names its own. */
	private var currentTabHref: String? = null

	/**
	 * A generation stamped on every readlist/tab context. [restart] bumps it on a
	 * switch; a list load, pagination, or a mutation's collection result captures it
	 * and applies its outcome only while it still matches ([tabUnchanged]). This is
	 * distinct from the [readsStarted]/[readApplied] read-ordering below, which orders
	 * overlapping reads *within one context*: the generation is what stops a read
	 * begun for the old readlist from landing its rows, metadata, remembered choice,
	 * loading completion, or error into the readlist the reader switched to.
	 */
	private var tabGeneration = 0

	private var contextGeneration = 0

	private var pending: PendingReplacement? = null
	private var savedList: SavedList? = recorder.restored
	private var place: SavedPlace? = null
	private var owesRead = false
	private var owedReadIn: ListGeneration? = null

	/** The server-advertised `create-session` action from the loaded collection,
	 * followed to mint the reader's browser session. Null against a server that
	 * hasn't advertised it, in which case the API falls back to a fixed path. */
	private var sessionAction: SirenAction? = null
	private var isLoadingMore = false
	private var isDrainingUploads = false

	/** How many stitched pages the list currently holds: 1 for a fresh first page,
	 * one more for each accepted deeper page. A post-action adoption re-follows the
	 * fresh `next` links to this depth, so the whole visible list is replaced with
	 * server truth rather than held stale (see [adoptFirstPage]). */
	private var pagesHeld = 0

	/** The read sequence that orders overlapping replacing reads. Every first-page
	 * read, reload-and-adopt, or action invocation allocates a [beginRead] ticket;
	 * a collected collection is applied only when its ticket beats the last one
	 * applied ([replace]), so a slower older read landing late can't overwrite a
	 * newer one. In-flight replacing reads drive [ReadingListState.isLoading]. */
	private var readsStarted = 0
	private var readApplied = 0
	private var readsInFlight = 0

	var shareTargetReconciliation: Job? = null
		private set

	var processingRefresh: Job? = null
		private set

	private var offlineDownloadRun: Job? = null

	private var isInForeground = true

	/** Whether a collection has ever been applied. Gates the foreground refresh so
	 * it never races the launch-time load with a second fetch. */
	private var hasLoadedOnce = false

	suspend fun loadIfNeeded() {
		if (hasLoadedOnce || states.value.isLoading) return
		if (savedList?.let { reopen(it) } != true) openHome()
	}

	private suspend fun reopen(saved: SavedList): Boolean {
		val generation = listGeneration
		val read = beginRead()
		try {
			val page = api.loadReadlist(path = saved.href)
			if (!tabUnchanged(generation)) return true
			if (page.currentTabHref == null) throw ApiError.Decoding()
			pagesHeld = saved.pagesHeld
			place = saved.place
			mutate {
				it.copy(
					searchText = saved.unsentText.orEmpty(),
					isSearchTextEdited = saved.unsentText != null,
					unappliedChoices = saved.unappliedChoices,
				)
			}
			adoptFirstPage(firstPage = page, href = saved.href, read = read)
			if (tabUnchanged(generation)) showPlace(saved)
			return true
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			if (!tabUnchanged(generation)) return true
			if (error is ApiError.Unauthorized || error is ApiError.NoToken) {
				handle(error)
				return true
			}
			if (!OfflineReading.isTransportFailure(error)) {
				keep(null)
				return false
			}
			val stored = cachedLaunchPage()
			if (stored == null) handle(error) else replace(stored, emptyList(), read)
			return true
		} finally {
			endRead()
		}
	}

	private fun showPlace(saved: SavedList) {
		val draft = saved.filterDraft?.let { choices -> appliedFilters?.copy(choices = choices) }
		mutate { shown ->
			val hasHeader = ResultsHeaderPresentation.of(state = shown, translations = translations) != null
			shown.copy(
				filterDraft = draft,
				restoredScroll = ListScroll.to(place = saved.place, articleIds = shown.articles.map { it.id }, hasHeader = hasHeader),
			)
		}
		states.value.articles.firstOrNull { it.id == saved.openArticleId }?.let(::openReader)
	}

	fun placeRestored() {
		mutate { it.copy(restoredScroll = null) }
	}

	fun placeMoved(firstVisibleKey: String, offset: Int) {
		place = if (states.value.articles.any { it.id == firstVisibleKey }) SavedPlace(articleId = firstVisibleKey, offset = offset) else null
		record()
	}

	private fun record() {
		val shown = states.value
		if (!shown.holdsPage || shown.showsStoredCopy) return
		keep(
			shown.tabs.firstOrNull { it.isCurrent }?.let { tab ->
				SavedList(
					href = tab.href,
					pagesHeld = pagesHeld,
					place = place,
					openArticleId = shown.readerPresentation?.articleId,
					unsentText = shown.searchText.takeIf { shown.isSearchTextEdited },
					filterDraft = shown.filterDraft?.choices,
					unappliedChoices = shown.unappliedChoices,
				)
			},
		)
	}

	private fun keep(list: SavedList?) {
		savedList = list
		recorder.record(list)
	}

	private suspend fun openHome() {
		val generation = listGeneration
		val read = beginRead()
		try {
			val entry = api.rediscoverReadlist()
			if (!tabUnchanged(generation)) return
			keepFirstPage(entry, href = null, generation = generation)
			val home = entry.homeHref
			if (home == null && lastViewed.href != null) return openRememberedReadlist(fallback = entry)
			val page = if (home == null || home == entry.currentReadlistHref) entry else loadFirstPage(path = home)
			if (tabUnchanged(generation)) {
				currentTabHref = page.currentTabHref ?: page.currentReadlistHref ?: home
				if (replace(page, emptyList(), read) && page !== entry) keepFirstPage(page, href = home, generation = generation)
			}
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			if (!tabUnchanged(generation)) return
			val page = if (OfflineReading.isTransportFailure(error)) cachedLaunchPage() else null
			if (page == null) handle(error) else replace(page, emptyList(), read)
		} finally {
			endRead()
		}
	}

	private suspend fun cachedLaunchPage(): ReadlistPage? {
		val entry = snapshot.firstPage(href = null)
		val last = lastViewed.currentTabHref?.let { snapshot.firstPage(href = it) }
			?: lastViewed.href?.let { snapshot.firstPage(href = it) }
		val home = lastViewed.homeHref ?: entry?.homeHref
		if (home != null) {
			val matching = listOfNotNull(last, entry).firstOrNull { it.currentReadlistHref == home }
			if (matching != null) return matching
			snapshot.firstPage(href = home)?.let { return it }
		}
		return last ?: entry
	}

	suspend fun refresh() {
		if (pending == null) fetchFirstPage() else owesRead = true
	}

	suspend fun selectSort(choice: SortChoice): Unit = replaceListing(ListReplacement(href = choice.href, source = ReplacementSource.Sort))

	fun typeSearch(text: String) {
		mutate { it.copy(searchText = text, isSearchTextEdited = true) }
	}

	suspend fun submitSearch() {
		val shown = states.value
		val action = shown.findAction ?: return
		if (!shown.canReplaceList) return
		val href = if (shown.searchText.isBlank()) {
			shown.findArticles?.clearSearch?.href
		} else {
			ReadlistQuery.href(action = action, text = shown.searchText, choices = ReadlistQuery.appliedChoices(action), baseUrl = api.baseUrl)
		}
		href?.let { replaceListing(ListReplacement(href = it, source = ReplacementSource.Search)) }
	}

	suspend fun clearSearchText() {
		typeSearch("")
		submitSearch()
	}

	suspend fun clearResults() {
		states.value.findArticles?.clear?.let { replaceListing(ListReplacement(href = it.href, source = ReplacementSource.Clear)) }
	}

	fun openFilters() {
		val applied = appliedFilters ?: return
		mutate { it.copy(filterDraft = applied.copy(choices = it.unappliedChoices ?: applied.choices)) }
	}

	fun toggleFilter(field: String, value: String) {
		mutate { it.copy(filterDraft = it.filterDraft?.toggled(field = field, value = value)) }
	}

	fun closeFilters() {
		mutate { it.copy(filterDraft = null) }
	}

	suspend fun applyFilters(draft: FilterDraft) {
		closeFilters()
		val shown = states.value
		val action = shown.findAction ?: return
		if (!shown.canReplaceList) return
		val isChanged = appliedFilters?.let(draft::differsFrom) == true
		mutate { it.copy(unappliedChoices = draft.choices.takeIf { isChanged }) }
		if (!isChanged) return
		val text = ReadlistQuery.textField(action)?.value.orEmpty()
		val href = if (draft.count == 0 && text.isEmpty()) {
			shown.findArticles?.clear?.href
		} else {
			ReadlistQuery.href(action = action, text = text, choices = draft.choices, baseUrl = api.baseUrl)
		}
		href?.let { replaceListing(ListReplacement(href = it, source = ReplacementSource.Filters)) }
	}

	suspend fun clearFilters() {
		closeFilters()
		states.value.findArticles?.clearFilters?.let { replaceListing(ListReplacement(href = it.href, source = ReplacementSource.Filters)) }
	}

	private val appliedFilters: FilterDraft? get() = states.value.findAction?.let(FilterDraft::applied)

	suspend fun retryReplacement() {
		states.value.replacementFailure?.let { replaceListing(it) }
	}

	fun dismissReplacementFailure() {
		mutate { it.copy(replacementFailure = null) }
	}

	private suspend fun replaceListing(replacement: ListReplacement) {
		if (pending?.replacement?.href == replacement.href) return
		val submitted = PendingReplacement(replacement)
		pending = submitted
		val generation = listGeneration
		val context = readerContext
		val read = beginRead()
		var isLatest = false
		var refusal: ApiError.Refused? = null
		mutate { it.copy(pendingReplacement = replacement, replacementFailure = null) }
		try {
			val page = api.loadReadlist(path = replacement.href)
			if (pending === submitted && tabUnchanged(generation)) accept(page, submitted = submitted, read = read)
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (refused: ApiError.Refused) {
			refusal = refused
		} catch (error: Exception) {
			if (pending === submitted && tabUnchanged(generation)) fail(replacement, error)
		} finally {
			endRead()
			isLatest = pending === submitted
			if (isLatest) {
				pending = null
				mutate { it.copy(pendingReplacement = null) }
			}
		}
		if (!isLatest || context != readerContext) return
		settle()
		if (context == readerContext) refusal?.let(::handle)
	}

	private suspend fun accept(page: ReadlistPage, submitted: PendingReplacement, read: Int) {
		if (page.currentTabHref == null) throw ApiError.Decoding()
		tabGeneration += 1
		isLoadingMore = false
		val accepted = listGeneration
		if (submitted.replacement.source in listOf(ReplacementSource.Search, ReplacementSource.Clear)) mutate { it.copy(isSearchTextEdited = false) }
		replace(page, emptyList(), read)
		mutate { it.copy(unappliedChoices = null, acceptedReplacements = it.acceptedReplacements + 1, replacementAnnouncement = ResultsHeaderPresentation.announcement(it)) }
		keepFirstPage(page, href = submitted.replacement.href, generation = accepted)
	}

	private fun fail(replacement: ListReplacement, error: Exception) {
		mutate { it.copy(replacementFailure = replacement) }
		if (error is ApiError.Unauthorized || error is ApiError.NoToken) handle(error)
	}

	private suspend fun settle() {
		val generation = listGeneration
		if (owesRead) {
			owesRead = false
			owedReadIn = generation
			try {
				reloadAndAdopt()
			} finally {
				owedReadIn = null
			}
		}
		if (tabUnchanged(generation)) renewFooter()
	}

	private fun renewFooter() {
		mutate { it.copy(footerIdentity = it.footerIdentity.copy(settles = it.footerIdentity.settles + 1)) }
	}

	/**
	 * Switches the status tab within the current readlist (To Read / Read) by its
	 * advertised href. A no-op when it is already the current tab. Otherwise a fresh
	 * load starts under a new context ([restart]) so a slower load from the tab just
	 * left can never land in the one switched to.
	 */
	suspend fun selectTab(href: String) {
		// A positive condition, not an early return, so the already-current no-op path
		// falls through synchronously rather than only via a tail-call resume the
		// coverage tool can't see (as in [handleForeground]).
		if (href != currentTabHref) {
			restart(href = href)
			mutate { it.copy(selectedTabHref = href) }
			fetchFirstPage()
		}
	}

	/**
	 * Switches to another readlist by its advertised href. A no-op when it is already
	 * the selected (or pending) readlist. Otherwise the selection flips immediately,
	 * the old tab metadata and rows clear, and a fresh load starts under a new
	 * context ([restart]) so a slower load from the readlist just left can never land
	 * in the new one.
	 */
	suspend fun select(identity: String, href: String) {
		if (identity != states.value.selectedReadlistHref) {
			mutate { it.copy(selectedReadlistHref = identity, tabs = emptyList(), selectedTabHref = null, findAction = null, searchText = "") }
			restart(href = href)
			fetchFirstPage()
		}
	}

	/** Toggles a readlist's membership in the shared-articles-drop set, then mirrors
	 * the persisted choice back into visible state so the row and menu badges update
	 * without a fetch. Removing the last extra leaves a chosen-empty answer, not an
	 * unasked one. */
	fun toggleSharedArticlesDrop(readlist: Readlist) {
		if (hasLoadedOnce && states.value.filingReadlists.none { it.identity == readlist.identity }) return
		if (readlist.matches(shareTarget.hrefs)) {
			shareTarget.remove(readlist.identity)
		} else {
			shareTarget.add(readlist.identity)
		}
		syncShareTargetHrefs()
	}

	/** Begins a fresh readlist/tab context: bumps the generation so in-flight loads
	 * from the previous context are ignored, aims the reload target at [href], and
	 * clears the rows and pagination the previous context held. */
	private fun restart(href: String) {
		tabGeneration += 1
		contextGeneration += 1
		pending = null
		owesRead = false
		currentTabHref = href
		nextHref = null
		pagesHeld = 0
		isLoadingMore = false
		mutate {
			it.copy(
				articles = emptyList(),
				hasMore = false,
				holdsPage = false,
				totalLabel = null,
				sortChoices = emptyList(),
				findArticles = null,
				isSearchTextEdited = false,
				filterDraft = null,
				unappliedChoices = null,
				pendingReplacement = null,
				replacementFailure = null,
				replacementAnnouncement = null,
				processingReceivedAt = emptyMap(),
				setHomeAction = null,
				homeStatus = null,
			)
		}
	}

	/**
	 * Older servers don't publish Home. Try the remembered readlist before showing
	 * their entry collection. Authentication failures still use session handling.
	 */
	private suspend fun openRememberedReadlist(fallback: ReadlistPage) {
		val href = lastViewed.href ?: return
		mutate { it.copy(selectedReadlistHref = href) }
		restart(href = href)
		val generation = listGeneration
		val read = beginRead()
		try {
			val page = loadFirstPage(path = href)
			if (!tabUnchanged(generation)) return
			page.homeHref?.takeIf { it != href }?.let { return select(identity = it, href = it) }
			if (replace(firstPage = page, deeperPages = emptyList(), read = read)) keepFirstPage(page, href = href, generation = generation)
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			if (!tabUnchanged(generation)) return
			when (error) {
				is ApiError.Unauthorized, is ApiError.NoToken -> handle(error)
				else -> {
					currentTabHref = null
					mutate { it.copy(selectedReadlistHref = null) }
					replace(fallback, emptyList(), read)
				}
			}
		} finally {
			endRead()
		}
	}

	private val listGeneration: ListGeneration
		get() = ListGeneration(tab = tabGeneration, signOuts = snapshot.generation)

	private fun tabUnchanged(generation: ListGeneration): Boolean = generation == listGeneration

	private val readerContext: ListGeneration
		get() = ListGeneration(tab = contextGeneration, signOuts = snapshot.generation)

	/** Mirrors the persisted share-destination choice into visible state, so the drop
	 * row and menu badges reflect a choice made here or in the share target without a
	 * network read. */
	private fun syncShareTargetHrefs() {
		mutate { it.copy(shareTargetHrefs = shareTarget.hrefs) }
	}

	private suspend fun fetchFirstPage() {
		val generation = listGeneration
		val href = currentTabHref
		val read = beginRead()
		// A locked account's reads still succeed, so a fresh load reconciles a
		// stale refusal banner (e.g. after verifying elsewhere): clear it here,
		// then re-surface it only if a later write (e.g. mark-as-read) is refused.
		mutate { it.copy(errorText = null, messages = emptyList()) }
		try {
			val page = loadFirstPage(path = href)
			if (!tabUnchanged(generation)) return
			if (replace(firstPage = page, deeperPages = emptyList(), read = read)) keepFirstPage(page, href = href, generation = generation)
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			if (tabUnchanged(generation)) handle(error)
		} finally {
			endRead()
		}
	}

	suspend fun loadMore() {
		val next = nextHref ?: return
		if (isLoadingMore || pending != null || owedReadIn == listGeneration) return
		// The context this append belongs to, and the list version it extends. A
		// readlist switch abandons it wholesale ([tabGeneration]); within the context,
		// if a replacement lands first the fetched page belongs to a superseded cursor
		// and is dropped rather than stitched onto the fresh list. A replacement merely
		// pending (not yet applied) does not invalidate it — only one that has actually
		// replaced the collection.
		val generation = listGeneration
		val listVersion = readApplied
		isLoadingMore = true
		try {
			val page = loadNextPage(href = next)
			if (tabUnchanged(generation) && listVersion == readApplied) {
				apply(page, replacing = false)
				keepNextPage(page, href = next, generation = generation)
			}
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			if (tabUnchanged(generation)) handle(error)
		} finally {
			// Only this context resets its own paging guard: a switch already reset it
			// for the new context, and a late completion must not stomp that.
			if (tabUnchanged(generation)) {
				isLoadingMore = false
				if (listVersion != readApplied) renewFooter()
			}
		}
	}

	/**
	 * Invokes an advertised action via the action's own href/method/fields through
	 * the generic invoker — both a row control and a collection-level toolbar
	 * control take this one path. The client supplies no field knowledge: every
	 * declared field's server-suggested `value` is posted, so a bare (action)
	 * invocation is sufficient — `update-status` carries its target status as the
	 * field `value`, not a client constant. On success the list converges to
	 * whatever collection the server drove the invoke back to — the post-action
	 * truth, carrying changes made elsewhere (an item marked unread on the website
	 * appears right here) — re-followed to the depth held; a response that is no
	 * collection re-reads the entry point instead. A failure surfaces the error and
	 * leaves the current list in place; there is no optimistic removal to roll back.
	 */
	suspend fun invoke(action: SirenAction) {
		val generation = listGeneration
		val context = readerContext
		val tabHref = currentTabHref
		val read = beginRead()
		try {
			val page = api.invoke(action)
			// A switch mid-mutation abandons the result rather than adopting it into
			// the new readlist.
			if (context == readerContext) {
				if (action.name == "set-home-readlist" && page != null) {
					val label = page.browseReadlists.find { it.isCurrent && it.identity == page.homeHref }?.label
					if (label != null) mutate { it.copy(homeStatus = translations.text(TranslationKey.READLIST_HOME_STATUS, label)) }
				}
				when {
					pending != null -> owesRead = true
					!tabUnchanged(generation) -> {
						owesRead = true
						settle()
					}
					page == null -> reloadAndAdopt()
					else -> adoptFirstPage(firstPage = page, href = page.currentTabHref ?: tabHref, read = read)
				}
			}
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			if (context == readerContext) handle(error)
		} finally {
			endRead()
		}
	}

	/**
	 * Reconciles the list after the reader reports a status change from inside the
	 * webview. The reader's own POST answers where no Siren body is available and
	 * the client cannot see which direction the toggle went, so it does not infer
	 * "read" and drop a row — it re-reads the collection and adopts the server's
	 * truth, which also brings in whatever changed elsewhere (e.g. an item marked
	 * unread on the website). A deep-scrolled list re-follows the fresh pages to the
	 * depth held rather than collapsing to the first page.
	 */
	suspend fun readerStatusChanged() = reloadAndAdopt()

	/**
	 * Re-reads the list when the app returns to the foreground, so changes made
	 * while away — a share-sheet save, an item marked unread on the website —
	 * appear without pull-to-refresh. Gated on a completed first load: at launch
	 * the launch-time load owns the fetch and this is a no-op. It also steps aside
	 * while a replacing read is in flight. A deep-scrolled list is re-read only when
	 * the share target has recorded a save the list has not shown — the one change
	 * worth the same first-page reset (and viewport yank) a pull-to-refresh performs;
	 * every other deep-scrolled return stays zero-network and holds the reader's
	 * position.
	 */
	suspend fun handleForeground() {
		isInForeground = true
		restartProcessingRefresh()
		// The reader may have answered the share question in the share target while
		// away, so re-read the choice into visible state on every return — even the
		// zero-network paths below where no collection is re-fetched.
		syncShareTargetHrefs()
		reloadForNewSave()
	}

	private suspend fun reloadForNewSave() {
		if (pending != null) {
			owesRead = owesRead || pagesHeld <= 1 || unseenSave.exists
			return
		}
		// Gated on a completed first load and no replacing read in flight; expressed
		// as positive conditions (not early returns) so the no-op paths fall through
		// this body synchronously rather than only via a tail-call resume.
		if (hasLoadedOnce && !states.value.isLoading) {
			if (pagesHeld > 1) {
				if (unseenSave.exists && !isLoadingMore) refresh()
			} else {
				reloadAndAdopt()
			}
		}
	}

	fun handleBackground() {
		isInForeground = false
		processingRefresh?.cancel()
	}

	private fun restartProcessingRefresh() {
		processingRefresh?.cancel()
		if (isInForeground && !states.value.isOffline) processingRefresh = scope.launch { refreshProcessingRows() }
	}

	private suspend fun refreshProcessingRows() {
		val generation = listGeneration
		val stalled = mutableSetOf<String>()
		while (true) {
			val pending = states.value.articles.mapNotNull { row ->
				row.processing?.takeIf { it.refreshHref !in stalled }?.let { PendingRow(row.id, it) }
			}
			if (pending.isEmpty()) return
			delay(pending.minOf { it.processing.refreshAfterSeconds } * MILLIS_PER_SECOND)
			val answers = coroutineScope {
				pending.map { row -> async { fetchRow(row) } }.awaitAll()
			}
			if (!tabUnchanged(generation)) return
			for (answer in answers) {
				when (answer) {
					is RowAnswer.Polled ->
						if (answer.article.id == answer.row.id) {
							replaceRow(answer)
						} else {
							stalled += answer.row.processing.refreshHref
						}
					is RowAnswer.Failed -> when (answer.error) {
						is ApiError.Unauthorized, is ApiError.NoToken -> {
							handle(answer.error)
							return
						}
						else -> {
							stalled += answer.row.processing.refreshHref
							reportProcessingRefreshFailure(answer.error.javaClass.simpleName)
						}
					}
				}
			}
		}
	}

	private suspend fun fetchRow(row: PendingRow): RowAnswer =
		try {
			RowAnswer.Polled(row, api.loadArticle(row.processing.refreshHref))
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			RowAnswer.Failed(row, error)
		}

	private fun replaceRow(answer: RowAnswer.Polled) {
		val polled = answer.article
		val fetchedHref = answer.row.processing.refreshHref
		val received = stamped(listOf(polled))
		mutate { current ->
			val holdsFetchedHref = current.articles.any { it.id == polled.id && it.processing?.refreshHref == fetchedHref }
			if (holdsFetchedHref) {
				current.copy(
					articles = current.articles.map { if (it.id == polled.id) polled.keepingEstimate(shownBy = it) else it },
					processingReceivedAt = if (polled.processing == null) {
						current.processingReceivedAt - polled.id
					} else {
						current.processingReceivedAt + received
					},
				)
			} else {
				current
			}
		}
	}

	private fun stamped(articles: List<Article>): Map<String, Instant> {
		val received = now()
		return articles.filter { it.processing?.estimate != null }.associate { it.id to received }
	}

	/**
	 * Probes the server when the in-app web sheet closes, so a session the
	 * sheet's own page just killed is discovered immediately. The sheet can host
	 * the account page, whose delete-account flow destroys every session and
	 * revokes every OAuth token server-side, and nothing else fires promptly
	 * after that: the activity never leaves the resumed state for an in-app sheet,
	 * and the foreground converge is zero-network for a paginated list with no
	 * pending share-sheet save — so without this probe the app would keep showing
	 * the deleted account's cached list until some later call happened to 401. The
	 * probe therefore always hits the network (no depth gate, unlike the foreground
	 * re-read): against a dead session it 401s, the refresh fails on the revoked
	 * token, and the failure funnels into the existing `onSessionExpired` sign-out —
	 * clearing the TokenStore and the cached UI. A live session pays one re-read,
	 * which doubles as the same reconciliation the foreground performs; a
	 * deep-scrolled list re-follows to the depth held.
	 */
	suspend fun handleWebSheetDismissal() = reloadAndAdopt()

	/**
	 * Collects a fresh collection to the depth held and applies it as one
	 * replacement. Starting from [firstPage], each freshly fetched page's own
	 * `next` href is followed — opaque hrefs only, never a reconstructed page
	 * number — while the collected depth is below [pagesHeld], stopping when the
	 * depth is reached, `next` is absent, or a hop fails. The displayed list is held
	 * until the whole collection is in hand, then the pages are applied together
	 * through [replace]'s ordering gate. A failed deeper hop keeps the pages fetched
	 * so far (their last `next` link is retryable through ordinary pagination) and
	 * surfaces the failure — but only if this replacement was the one accepted, so a
	 * superseded older adoption publishes neither its rows nor its hop error.
	 */
	private suspend fun adoptFirstPage(firstPage: ReadlistPage, href: String?, read: Int) {
		val generation = listGeneration
		val deeperPages = mutableListOf<ReadlistPage>()
		var hopFailure: Exception? = null
		while (deeperPages.size + 1 < pagesHeld) {
			val next = (deeperPages.lastOrNull() ?: firstPage).nextHref ?: break
			try {
				val page = loadNextPage(href = next)
				if (!tabUnchanged(generation)) return
				deeperPages.add(page)
			} catch (cancellation: CancellationException) {
				throw cancellation
			} catch (error: Exception) {
				if (!tabUnchanged(generation)) return
				hopFailure = error
				break
			}
		}
		if (!replace(firstPage, deeperPages, read)) return
		if (hopFailure != null) handle(hopFailure)
		keepFirstPage(firstPage, href = href, generation = generation)
		(listOf(firstPage) + deeperPages).zipWithNext { page, deeper -> page.nextHref to deeper }.forEach { (next, deeper) ->
			if (next != null) keepNextPage(deeper, href = next, generation = generation)
		}
	}

	/**
	 * Re-reads the first page and adopts it to the depth held. Always starts its
	 * own read — no in-flight early return — so a required reconciliation (a reader
	 * report, a sheet dismissal) is never dropped behind a busy guard; the read
	 * sequence, not suppression, is what keeps overlapping reads in order.
	 */
	private suspend fun reloadAndAdopt() {
		if (pending != null) {
			owesRead = true
			return
		}
		val generation = listGeneration
		val href = currentTabHref
		val read = beginRead()
		try {
			val page = loadFirstPage(path = href)
			if (tabUnchanged(generation)) adoptFirstPage(firstPage = page, href = href, read = read)
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			if (tabUnchanged(generation)) handle(error)
		} finally {
			endRead()
		}
	}

	/**
	 * Applies a collected collection under the read-ordering gate: an older read
	 * landing after a newer one has already applied is refused, so it cannot repaint
	 * a superseded list. Starting a newer read alone does not invalidate an older
	 * in-flight one — only a newer one that has actually applied. Returns whether
	 * this collection was applied.
	 */
	private fun replace(firstPage: ReadlistPage, deeperPages: List<ReadlistPage>, read: Int): Boolean {
		if (read <= readApplied) return false
		readApplied = read
		apply(firstPage, replacing = true)
		for (page in deeperPages) apply(page, replacing = false)
		if (!firstPage.isStoredCopy) reconcileShareTargets(against = firstPage)
		return true
	}

	private suspend fun loadFirstPage(path: String?): ReadlistPage = loadOrStored(path) { snapshot.firstPage(path) }

	private suspend fun loadNextPage(href: String): ReadlistPage = loadOrStored(href) { snapshot.nextPage(href) }

	private suspend fun loadOrStored(path: String?, stored: suspend () -> ReadlistPage?): ReadlistPage =
		try {
			api.loadReadlist(path = path)
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			if (!OfflineReading.isTransportFailure(error)) throw error
			stored() ?: throw error
		}

	private suspend fun keepFirstPage(page: ReadlistPage, href: String?, generation: ListGeneration) {
		if (page.isPlainLiveList) snapshot.keepFirstPage(page, href = href, generation = generation.signOuts)
	}

	private suspend fun keepNextPage(page: ReadlistPage, href: String, generation: ListGeneration) {
		if (page.isPlainLiveList) snapshot.keepNextPage(page, href = href, generation = generation.signOuts)
	}

	private fun reconcileShareTargets(against: ReadlistPage) {
		if (shareTargetReconciliation?.isActive == true) return
		val advertised = against.readlists
		if (advertised.isEmpty()) return
		val unadvertised = shareTarget.hrefs.filterNot { href -> advertised.any { it.matches(listOf(href)) } }
		if (unadvertised.isEmpty()) return
		val mainline = listOfNotNull(against.rootHref)
		shareTargetReconciliation = scope.launch { rewriteUnadvertisedShareTargets(advertised, mainline, unadvertised) }
	}

	private suspend fun rewriteUnadvertisedShareTargets(
		advertised: List<Readlist>,
		mainline: List<String>,
		unadvertised: List<String>,
	) {
		for (persisted in unadvertised) {
			val followed = try {
				api.loadReadlist(path = persisted)
			} catch (_: Exception) {
				currentCoroutineContext().ensureActive()
				continue
			}
			if (persisted !in shareTarget.hrefs) continue
			val answered = followed.chain + listOfNotNull(followed.currentReadlistHref)
			val resolved = advertised.firstOrNull { it.matches(answered) }
			if (resolved == null || resolved.matches(mainline)) {
				shareTarget.remove(persisted)
			} else {
				shareTarget.rewrite(from = persisted, to = resolved.identity)
			}
		}
		syncShareTargetHrefs()
	}

	/**
	 * Opens the reader for a tapped row. A row whose server response carries no
	 * usable read link is read-only, so this is a no-op for it — no sheet opens.
	 * The sheet is presented immediately; the session cookie is minted inside it.
	 *
	 * The server `read` link is the same href every client follows; the app appends
	 * `?platform=android` here so the server renders the reader chromeless inside
	 * the WebView, where the native list is the chrome. An href the client can't
	 * resolve is treated as absent (read-only row).
	 */
	fun openReader(article: Article) {
		val href = article.readHref ?: return
		val readerUrl = ReaderRequest.url(href, api.baseUrl) ?: return
		mutate { it.copy(readerPresentation = ReaderPresentation(readerUrl, article.id, ReaderSheetPurpose.Article)) }
	}

	/**
	 * Follows a navigable collection-level link (e.g. the `account` link) by opening
	 * its resolved href in the same in-app web view the reader uses. A link the
	 * client can't resolve (missing or foreign-scheme href) is a no-op, so an
	 * unactionable link advertised by the server never opens a blank sheet.
	 *
	 * The href is the server's own; the app appends its app-shell marker so the
	 * server knows the page is hosted in the deep-link-intercepting sheet and may
	 * answer with a `readplace://` control.
	 */
	fun open(link: SirenLink) {
		present(link, ReaderSheetPurpose.Page)
	}

	fun openUploadRecovery(link: SirenLink) {
		present(link, ReaderSheetPurpose.UploadRecovery)
	}

	fun openSettings(destination: ReadlistDestination) {
		val url = Href.resolve(destination.href, api.baseUrl) ?: return
		if (isOnServerOrigin(url)) presentInShell(url, ReaderSheetPurpose.Settings)
	}

	private fun isOnServerOrigin(url: String): Boolean =
		runCatching { URI(url).isSameOriginAs(URI(api.baseUrl)) }.getOrDefault(false)

	fun openUploadedItem(id: MediaUploadId, link: SirenLink) {
		present(link, ReaderSheetPurpose.UploadedItem)
		dismissUpload(id)
	}

	private fun present(link: SirenLink, purpose: ReaderSheetPurpose) {
		val href = link.href ?: return
		val url = Href.resolve(href, api.baseUrl) ?: return
		presentInShell(url, purpose)
	}

	private fun presentInShell(url: String, purpose: ReaderSheetPurpose) {
		val shellUrl = Href.appending(url, AppConfig.APP_SHELL_QUERY_NAME, AppConfig.APP_SHELL_QUERY_VALUE)
		mutate { it.copy(readerPresentation = ReaderPresentation(shellUrl, articleId = null, purpose = purpose)) }
	}

	fun closeReader() {
		mutate { it.copy(readerPresentation = null) }
		savedList?.let { keep(it.copy(openArticleId = null)) }
	}

	fun dismissError() {
		mutate { it.copy(errorText = null) }
	}

	fun dismissUpload(id: MediaUploadId) {
		uploads.delete(id)
	}

	fun tryUploadAgain(id: MediaUploadId) {
		retryUpload(id)
	}

	private fun showUploads(snapshot: MediaUploadSnapshot) {
		mutate { it.copy(mediaUploads = MediaUploadStatus.lines(snapshot, translations)) }
		val saved = snapshot.records.filter { it.phase == MediaUploadPhase.DONE && reloadedUploads.add(it.id) }
		if (saved.isNotEmpty()) scope.launch { reloadForNewSave() }
	}

	fun dismissOfflineDownloadFailure() {
		mutate { it.copy(offlineDownloadFailureText = null) }
	}

	fun dismissWarning() {
		mutate { it.copy(warningText = null) }
	}

	fun dismissMessages() {
		mutate { it.copy(messages = emptyList()) }
	}

	suspend fun captureBlockedArticle(): CaptureEnding {
		val articleId = states.value.readerPresentation?.articleId ?: return CaptureEnding.NotCopied
		val article = states.value.articles.firstOrNull { it.id == articleId } ?: return CaptureEnding.NotCopied
		try {
			val outcome = healBlockedArticle(article.url)
			val failureText = outcome.failureText(translations)
			if (failureText != null) {
				mutate { it.copy(errorText = failureText) }
			} else {
				reloadAndAdopt()
			}
			return outcome.ending
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			handle(error)
			return CaptureEnding.NotCopied
		}
	}

	fun claimAutomaticCapture(): Boolean {
		val article = openArticle() ?: return false
		return automaticCaptureAttempts.claim(article.id)
	}

	suspend fun captureArticleAutomatically(): CaptureEnding {
		val article = openArticle() ?: return CaptureEnding.NotCopied
		try {
			val outcome = healArticleAutomatically(article.url)
			val failureText = outcome.failureText(translations)
			if (failureText != null) {
				reportAutomaticCaptureFailure(failureText)
			} else {
				reloadAndAdopt()
			}
			return outcome.ending
		} catch (cancellation: CancellationException) {
			throw cancellation
		} catch (error: Exception) {
			when (error) {
				is ApiError.Unauthorized, is ApiError.NoToken -> handle(error)
				else -> reportAutomaticCaptureFailure("request failed")
			}
			return CaptureEnding.NotCopied
		}
	}

	private fun openArticle(): Article? {
		val articleId = states.value.readerPresentation?.articleId ?: return null
		return states.value.articles.firstOrNull { it.id == articleId }
	}

	suspend fun drainStagedUploads() {
		if (isDrainingUploads) return
		isDrainingUploads = true
		try {
			drainUploadJobs()
		} finally {
			isDrainingUploads = false
		}
	}

	fun downloadUnreadOffline() {
		if (offlineDownloadRun != null) return
		val href = states.value.offlineDownloadHref ?: return
		mutate {
			it.copy(
				offlineDownload = OfflineDownloadProgress(completed = 0, total = 0),
				interruptedOfflineDownload = null,
				offlineDownloadFailureText = null,
			)
		}
		val run = scope.launch(start = CoroutineStart.LAZY) {
			try {
				val outcome = downloadUnreadOffline(OfflineDownloadRequest(startHref = href, sessionAction = sessionAction)) { progress ->
					mutate { it.copy(offlineDownload = progress) }
				}
				outcome.failureText(translations)?.let { text -> mutate { it.copy(offlineDownloadFailureText = text) } }
			} catch (error: Exception) {
				if (currentCoroutineContext().isActive) handle(error)
			} finally {
				offlineDownloadRun = null
				mutate { it.copy(offlineDownload = null) }
			}
			currentCoroutineContext().ensureActive()
			offerInterruptedDownload()
		}
		offlineDownloadRun = run
		run.start()
	}

	fun closeOfflineDownload() {
		when (states.value.offlineDownloadStatus) {
			is OfflineDownloadStatus.Running -> cancelOfflineDownload()
			is OfflineDownloadStatus.Resumable -> dismissOfflineDownloadResume()
			null -> Unit
		}
	}

	private fun cancelOfflineDownload() {
		val run = offlineDownloadRun ?: return
		run.cancel()
		scope.launch {
			run.join()
			offerInterruptedDownload()
		}
	}

	suspend fun offerInterruptedDownload() {
		val run = manifest.incompleteRun()
		if (offlineDownloadRun != null) return
		mutate { it.copy(interruptedOfflineDownload = run) }
	}

	private fun dismissOfflineDownloadResume() {
		mutate { it.copy(interruptedOfflineDownload = null) }
		scope.launch { manifest.forgetRun() }
	}

	suspend fun stopOfflineDownload(): Unit = offlineDownloadRun?.cancelAndJoin() ?: Unit

	/** Mints the cookie session the reader webview needs from the current bearer. */
	suspend fun mintReaderSession(): ReaderSessionMint =
		try {
			ReaderSessionMint.Minted(api.bootstrapSession(sessionAction))
		} catch (error: Exception) {
			when {
				!currentCoroutineContext().isActive -> ReaderSessionMint.Superseded
				OfflineReading.isTransportFailure(error) -> ReaderSessionMint.Offline
				else -> {
					handle(error)
					ReaderSessionMint.Failed
				}
			}
		}

	suspend fun offlineSource(readerUrl: String): ReaderOfflineSource {
		val kept = readerPages.find(readerUrl)
		return when {
			kept != null -> ReaderOfflineSource.Kept(kept)
			readerCopy.isShowable(readerUrl) -> ReaderOfflineSource.CacheRecord
			else -> ReaderOfflineSource.Missing
		}
	}

	fun readerLoadChanged(presentation: ReaderPresentation, phase: ReaderLoadPhase, cacheMode: ReaderCacheMode) {
		if (presentation.purpose == ReaderSheetPurpose.Settings) return
		if (ReaderLoad.confirmsStoredCopy(phase = phase, cacheMode = cacheMode)) scope.launch { readerCopy.record(presentation.readerUrl) }
	}

	/**
	 * Applies a loaded page to the list. A replacing load (first page, refresh, or
	 * a post-action collection) becomes the whole list. A paginated load appends the
	 * rows the list doesn't already hold.
	 */
	private fun apply(page: ReadlistPage, replacing: Boolean) {
		val current = states.value
		val reconciled: ReadingListState
		if (replacing) {
			pagesHeld = 1
			sessionAction = page.action(named = "create-session")
			// The list now holds first-page server truth, so any share-sheet save
			// recorded up to this point has been shown — including one saved before
			// a cold launch, which the launch load itself surfaces.
			if (!page.isStoredCopy) {
				unseenSave.clear()
			}
			when {
				page.isPlainLiveList -> lastViewed.remember(homeHref = page.homeHref, currentTabHref = page.currentTabHref)
				!page.isStoredCopy -> lastViewed.rememberHome(page.homeHref)
			}
			// The advertised current tab becomes the reload target; a collection that
			// names none keeps the target the switch or launch aimed at.
			page.currentTabHref?.let { currentTabHref = it }
			// Remember a readlist only when the server confirms it as current — never a
			// mere menu tap, and never fabricated when the collection names none.
			if (page.findArticles == null) page.currentReadlistHref?.let { lastViewed.remember(it) }
			val shown = current.articles.associateBy { it.id }
			val articles = page.articles.map { it.keepingEstimate(shownBy = shown[it.id]) }
			val findAction = page.findArticlesAction?.takeIf {
				ReadlistQuery.href(action = it, text = "", choices = emptyMap(), baseUrl = api.baseUrl) != null
			}
			val appliedText = findAction?.let(ReadlistQuery::textField)?.value.orEmpty()
			val stillProcessing = articles.filter { it.processing != null }.map { it.id }.toSet()
			reconciled = current.copy(
				articles = articles,
				totalLabel = page.totalLabel,
				findAction = findAction,
				findArticles = page.findArticles,
				searchText = if (current.isSearchTextEdited) current.searchText else appliedText,
				sortChoices = ReadlistSort.choices(entries = page.sortEntries, baseUrl = api.baseUrl),
				// A fresh successful collection reconciles transient banners: a stale
				// write-refusal (e.g. a since-verified locked account) or error is cleared
				// here, re-surfacing only if a later write is refused.
				messages = emptyList(),
				errorText = null,
				// The toolbar is sourced from the current collection (a replacing load). A
				// paginated page only appends rows, so it neither clears the controls when it
				// advertises none nor flaps them to a page-scoped set — the first page owns
				// the toolbar for the whole scroll.
				collectionAffordances = toolbarOf(page),
				appearance = page.appearance,
				offersFileUpload = page.uploadHref != null,
				readlistHint = page.hint?.let { hint ->
					Href.resolve(hint.linkHref, api.baseUrl)?.let { url -> ReadlistHintContent(text = hint.text, linkLabel = hint.linkLabel, url = url) }
				},
				rootHref = page.rootHref,
				homeHref = page.homeHref,
				setHomeAction = page.action(named = "set-home-readlist").takeUnless { page.isStoredCopy },
				tabs = page.tabs,
				tabsHoldResults = page.findArticles != null,
				readlists = page.browseReadlists,
				filingReadlists = page.readlists,
				selectedTabHref = page.currentTabHref ?: current.selectedTabHref,
				selectedReadlistHref = page.currentReadlistHref ?: current.selectedReadlistHref,
				shareTargetHrefs = shareTarget.hrefs,
				processingReceivedAt = current.processingReceivedAt.filterKeys { it in stillProcessing } + stamped(page.articles),
			)
		} else {
			val existing = current.articles.map { it.id }.toSet()
			val appended = page.articles.filter { it.id !in existing }
			reconciled = current.copy(
				articles = current.articles + appended,
				processingReceivedAt = current.processingReceivedAt + stamped(appended),
			)
			pagesHeld += 1
		}
		hasLoadedOnce = true
		nextHref = page.nextHref
		states.value = reconciled.copy(
			hasMore = page.nextHref != null,
			holdsPage = true,
			showsStoredCopy = page.isStoredCopy,
			footerIdentity = current.footerIdentity.copy(nextHref = page.nextHref),
			warningText = if (page.isStoredCopy) null else page.warning?.message,
			isOffline = page.isStoredCopy,
			errorText = when {
				page.isStoredCopy -> translations.text(TranslationKey.OFFLINE_BANNER)
				reconciled.errorText == translations.text(TranslationKey.OFFLINE_BANNER) -> null
				else -> reconciled.errorText
			},
		)
		record()
		restartProcessingRefresh()
	}

	/**
	 * Derives the toolbar from a page's advertised affordances: a client-derived
	 * subset — each one the client can present as a toolbar control, dropping the
	 * rest by their presentation (a structural navigation link the client follows
	 * itself for pagination/identity, or a capture-only save reachable only via
	 * the Share Sheet) — not by name-gating a known capability. The client-side
	 * add (+) control is always appended so the reading list can reach the Share
	 * help regardless of what the server advertised. Because that + is client-owned,
	 * a same-token server affordance is dropped first (via the single isAddLinksHelp
	 * source), so the injected control stays canonical and a server that re-advertises
	 * add-links-help never renders a duplicate +.
	 */
	private fun toolbarOf(page: ReadlistPage): List<Affordance> {
		val serverControls = page.affordances.filter {
			it.isToolbarControl && !Affordance.isAddLinksHelp(it.token)
		}
		return serverControls + addLinksHelp
	}

	/** Allocates the next read ticket and marks a replacing read in flight, which
	 * drives [ReadingListState.isLoading]. Balanced by [endRead] in a `finally`. */
	private fun beginRead(): Int {
		readsStarted += 1
		readsInFlight += 1
		mutate { it.copy(isLoading = readsInFlight > 0) }
		return readsStarted
	}

	/** Releases a read started by [beginRead]; loading clears only once no replacing
	 * read remains, so one completion never hides another still in flight. */
	private fun endRead() {
		readsInFlight -= 1
		mutate { it.copy(isLoading = readsInFlight > 0) }
	}

	private fun handle(error: Exception) {
		when (error) {
			is ApiError.Unauthorized, is ApiError.NoToken -> {
				val run = offlineDownloadRun
				if (run != null) {
					scope.launch {
						run.cancelAndJoin()
						onSessionExpired()
					}
				} else {
					onSessionExpired()
				}
			}
			is ApiError.Refused ->
				if (error.messages.isEmpty()) {
					mutate { it.copy(errorText = messageOf(error, translations)) }
				} else {
					mutate { it.copy(messages = error.messages) }
				}
			else ->
				if (OfflineReading.isTransportFailure(error)) {
					processingRefresh?.cancel()
					mutate { it.copy(isOffline = true, errorText = translations.text(TranslationKey.OFFLINE_BANNER)) }
				} else {
					mutate { it.copy(errorText = messageOf(error, translations) ?: error.toString()) }
				}
		}
	}

	private fun mutate(transform: (ReadingListState) -> ReadingListState) {
		states.update(transform)
		record()
	}

	private class PendingReplacement(val replacement: ListReplacement)

	private data class ListGeneration(val tab: Int, val signOuts: Long)

	private class PendingRow(val id: String, val processing: ArticleProcessing)

	private sealed interface RowAnswer {
		val row: PendingRow

		class Polled(override val row: PendingRow, val article: Article) : RowAnswer
		class Failed(override val row: PendingRow, val error: Exception) : RowAnswer
	}

	private companion object {
		const val MILLIS_PER_SECOND = 1_000L
	}
}

private fun Article.keepingEstimate(shownBy: Article?): Article {
	val answer = processing ?: return this
	if (answer.estimate != null) return this
	val estimate = shownBy?.processing?.estimate ?: return this
	return copy(processing = answer.copy(estimate = estimate))
}

private val ReadlistPage.isPlainLiveList: Boolean get() = !isStoredCopy && findArticles == null

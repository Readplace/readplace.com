import Combine
import Foundation

struct ReadlistHint: Equatable {
	let text: String
	let linkLabel: String
	let url: URL
}

@MainActor
final class ReadingListViewModel: ObservableObject {
	@Published private(set) var articles: [Article] = []
	@Published private(set) var isLoading = false
	@Published private(set) var hasMore = false
	@Published private(set) var setHomeAction: SirenAction?
	@Published private(set) var homeStatus: String?
	private var homeHref: String?
	@Published var errorText: String?
	@Published var warningText: String?
	@Published var contentBannerText: String?
	/// Server-authored messages surfaced to the UI (e.g. a locked-account refusal),
	/// rendered generically — the client owns no per-feature knowledge of them.
	@Published var messages: [ServerMessage] = []
	/// Set when a readable row is tapped, or when a navigable collection link is
	/// invoked; drives the reader/web sheet. The session cookie is minted inside
	/// the sheet, so the sheet opens without waiting.
	@Published var readerPresentation: ReaderPresentation?
	/// The "add links via Share" help page the reading list's + control opens in a
	/// webview. A client-owned path resolved against the API base — the client holds
	/// it itself rather than reading it from the server's add-links-help link — so the
	/// + control works before (and regardless of) a readlist load. It carries the
	/// app-shell marker so the server renders the page chromeless with a "← Back to
	/// readlist" deep link, the same way the account page does inside this sheet.
	let addLinksHelpURL: URL?

	/// The collection-level controls the toolbar renders. The server's own collection
	/// affordances are looped (each presentable one becomes a control), and the
	/// client-side add (+) control that opens the Share help is always present — it is
	/// injected by the client and kept canonical, so any add-links-help the server
	/// also advertises is deduped rather than rendered as a second +.
	@Published private(set) var collectionAffordances: [Affordance] = [ReadingListViewModel.addLinksHelp]
	@Published private(set) var tabs: [ReadlistTab] = []
	@Published private(set) var selectedTabHref: String?
	@Published private(set) var readlists: [Readlist] = []
	@Published private(set) var selectedReadlistHref: String?
	@Published private(set) var appearance: String?
	@Published private(set) var hint: ReadlistHint?
	@Published private(set) var offlineDownload: OfflineDownloadProgress?
	@Published private(set) var isOffline = false
	@Published private(set) var processingReceivedAt: [String: Date] = [:]

	private var nextHref: String?
	private var filingReadlists: [Readlist] = []
	private var rootHref: String?
	private var currentTabHref: String?
	private var tabGeneration = 0
	private var readsStarted = 0
	private var readApplied = 0
	private var readsInFlight = 0 {
		didSet { isLoading = readsInFlight > 0 }
	}
	/// The server-advertised `create-session` action from the loaded collection,
	/// followed to mint the reader's browser session. Nil against a server that
	/// hasn't advertised it, in which case the API falls back to a fixed path.
	private var sessionAction: SirenAction?
	private var handoffAction: SirenAction?
	private var isLoadingMore = false
	private var isDrainingUploads = false
	private var offlineDownloadTask: Task<Void, Never>?
	private(set) var shareTargetReconciliation: Task<Void, Never>?
	private(set) var processingRefresh: Task<Void, Never>?
	private var isInForeground = true
	private var pagesHeld = 0
	/// Whether a collection has ever been applied. Gates the foreground refresh so
	/// it never races the initial `.task` load with a second fetch at launch.
	private var hasLoadedOnce = false

	private let api: ReadplaceAPI
	private let jobs: UploadJobStore?
	private let unseenSave: UnseenSave?
	private let shareTarget: ShareTarget?
	private let lastViewed: LastViewedReadlist
	private let snapshot: OfflineReadlistSnapshot
	private let manifest: OfflineDownloadManifest
	private let backgroundTime: BackgroundTimeKeeping
	private let automaticCaptureAttempts: AutomaticCaptureAttempts
	private let reportAutomaticCaptureFailure: (String) -> Void
	private let now: () -> Date
	private let pauseBeforeRefresh: (TimeInterval) async throws -> Void
	private let reportProcessingRefreshFailure: (String) -> Void
	private let onSessionExpired: () -> Void
	private var manifestChanges: AnyCancellable?

	/// The reading list's client-side add (+) control: a navigable `add-links-help`
	/// affordance the client injects itself rather than discovering from the server.
	/// Tapping it opens the native Share-help sheet (`ToolbarRoute.presentAddLinksHelp`);
	/// the client ignores any add-links-help the server advertises and treats this one
	/// as canonical, so the toolbar's add control is owned entirely by the client.
	/// Built from constant inputs, so it always constructs.
	private static let addLinksHelp: Affordance = {
		let link = SirenLink(rel: ["add-links-help"], href: AppConfig.addLinksHelpPath, title: CatalogText.addLinksToolbarLabel.text)
		guard let affordance = Affordance(link: link) else {
			preconditionFailure("the client add-links-help affordance is built from constant inputs and must construct")
		}
		return affordance
	}()

	init(
		api: ReadplaceAPI,
		jobs: UploadJobStore?,
		unseenSave: UnseenSave?,
		shareTarget: ShareTarget?,
		lastViewed: LastViewedReadlist,
		snapshot: OfflineReadlistSnapshot,
		manifest: OfflineDownloadManifest,
		backgroundTime: BackgroundTimeKeeping,
		automaticCaptureAttempts: AutomaticCaptureAttempts,
		reportAutomaticCaptureFailure: @escaping (String) -> Void,
		now: @escaping () -> Date,
		pauseBeforeRefresh: @escaping (TimeInterval) async throws -> Void,
		reportProcessingRefreshFailure: @escaping (String) -> Void,
		onSessionExpired: @escaping () -> Void
	) {
		self.api = api
		self.jobs = jobs
		self.unseenSave = unseenSave
		self.shareTarget = shareTarget
		self.lastViewed = lastViewed
		self.snapshot = snapshot
		self.manifest = manifest
		self.backgroundTime = backgroundTime
		self.automaticCaptureAttempts = automaticCaptureAttempts
		self.reportAutomaticCaptureFailure = reportAutomaticCaptureFailure
		self.now = now
		self.pauseBeforeRefresh = pauseBeforeRefresh
		self.reportProcessingRefreshFailure = reportProcessingRefreshFailure
		self.onSessionExpired = onSessionExpired
		// Append the same app-shell marker `open(link:)` puts on the account href, so
		// the help page is served chromeless with a deep-link back to the native list.
		// A URL that can't take the marker resolves to nil — the + control then shows
		// its native fallback rather than opening a marker-less page.
		addLinksHelpURL = Href.resolve(AppConfig.addLinksHelpPath, baseURL: api.baseURL)
			.flatMap { Href.appending(AppConfig.appShellQueryItem, to: $0) }
		manifestChanges = manifest.objectWillChange.sink { [objectWillChange] in objectWillChange.send() }
	}

	func loadIfNeeded() async {
		guard !hasLoadedOnce, !isLoading else { return }
		let generation = tabGeneration
		let read = beginRead()
		defer { endRead() }
		do {
			let entry = try await api.followReadlist()
			guard tabUnchanged(since: generation) else { return }
			snapshot.save(entry, href: nil, savedAt: Date())
			if entry.homeHref == nil, lastViewed.href != nil {
				return await openRememberedReadlist(fallback: entry)
			}
			let home = entry.homeHref
			let page: ReadlistPage
			if home == nil || home == entry.currentReadlistHref {
				page = entry
			} else {
				page = try await loadList(path: home)
			}
			guard tabUnchanged(since: generation) else { return }
			currentTabHref = page.currentTabHref ?? page.currentReadlistHref ?? home
			reconcileShareTargets(against: page)
			replace(with: page, deeperPages: [], read: read)
		} catch {
			guard tabUnchanged(since: generation) else { return }
			if OfflineReading.isTransportFailure(error), let page = cachedLaunchPage() {
				replace(with: page, deeperPages: [], read: read)
			} else {
				handle(error)
			}
		}
	}

	func refresh() async {
		await fetchFirstPage()
	}

	func select(tabHref: String) async {
		guard tabHref != currentTabHref else { return }
		restart(at: tabHref)
		selectedTabHref = tabHref
		await fetchFirstPage()
	}

	func select(readlistHref: String) async {
		guard readlistHref != selectedReadlistHref else { return }
		selectedReadlistHref = readlistHref
		tabs = []
		selectedTabHref = nil
		restart(at: readlistHref)
		await fetchFirstPage()
	}

	var shareTargetHrefs: Set<String> { shareTarget?.hrefs ?? [] }

	func toggleSharedArticlesDrop(into readlist: Readlist) {
		guard !hasLoadedOnce || filingReadlists.contains(where: { $0.href == readlist.href }) else { return }
		objectWillChange.send()
		if Href.matches(readlist.href, anyOf: Array(shareTargetHrefs), baseURL: api.baseURL) {
			shareTarget?.remove(href: readlist.href)
		} else {
			shareTarget?.add(href: readlist.href)
		}
	}

	var offersReadlistSwitching: Bool { readlists.count > 1 }

	var currentReadlistDescription: String? { readlists.first { isOnScreen($0) }?.description }

	var currentReadlistLabel: String? {
		readlists.first { isOnScreen($0) }?.label
	}

	private func isOnScreen(_ readlist: Readlist) -> Bool {
		Href.matches(readlist.href, anyOf: [selectedReadlistHref].compactMap { $0 }, baseURL: api.baseURL)
	}

	var sharedArticlesDrop: SharedArticlesDrop? {
		guard shareTarget != nil, offersReadlistSwitching, let landing = tabs.first?.href, landing == selectedTabHref,
			let readlist = filingReadlists.first(where: { isOnScreen($0) })
		else { return nil }
		return SharedArticlesDrop(
			readlist: readlist, mainlineHref: rootHref, tickedHrefs: shareTargetHrefs, baseURL: api.baseURL
		)
	}

	var readlistMenu: [ReadlistMenuItem] {
		ReadlistMenuItem.items(
			readlists: readlists,
			selectedHref: selectedReadlistHref,
			mainlineHref: rootHref,
			shareTargetHrefs: shareTargetHrefs,
			baseURL: api.baseURL,
			homeHref: homeHref
		)
	}

	private func cachedLaunchPage() -> ReadlistPage? {
		let now = Date()
		let entry = snapshot.page(href: nil, now: now)
		let last = [lastViewed.currentTabHref, lastViewed.landingTabHref, lastViewed.href]
			.compactMap { $0 }
			.lazy.compactMap { self.snapshot.page(href: $0, now: now) }
			.first
		if let home = lastViewed.homeHref ?? entry?.homeHref {
			if let last, last.currentReadlistHref == home { return last }
			if let page = snapshot.page(href: home, now: now) { return page }
			if let entry, entry.currentReadlistHref == home { return entry }
		}
		return last ?? entry
	}

	private func restart(at href: String) {
		processingRefresh?.cancel()
		tabGeneration += 1
		currentTabHref = href
		setHomeAction = nil
		homeStatus = nil
		articles = []
		nextHref = nil
		hasMore = false
		pagesHeld = 0
		isLoadingMore = false
	}

	private func openRememberedReadlist(fallback: ReadlistPage) async {
		guard let href = lastViewed.href else { return }
		let landing = lastViewed.landingTabHref ?? href
		selectedReadlistHref = href
		restart(at: landing)
		let generation = tabGeneration
		let read = beginRead()
		defer { endRead() }
		do {
			let page = try await loadList(path: landing, orStored: landing == href ? nil : href)
			guard tabUnchanged(since: generation) else { return }
			if let home = page.homeHref, home != href { return await select(readlistHref: home) }
			replace(with: page, deeperPages: [], read: read)
		} catch {
			guard tabUnchanged(since: generation) else { return }
			switch error {
			case APIError.unauthorized, APIError.noToken:
				handle(error)
			default:
				currentTabHref = nil
				selectedReadlistHref = nil
				replace(with: fallback, deeperPages: [], read: read)
			}
		}
	}

	private func tabUnchanged(since generation: Int) -> Bool {
		generation == tabGeneration
	}

	private func loadList(path: String?, orStored alternative: String? = nil) async throws -> ReadlistPage {
		do {
			let page = try await api.loadReadlist(path: path)
			snapshot.save(page, href: path, savedAt: Date())
			reconcileShareTargets(against: page)
			return page
		} catch let error where OfflineReading.isTransportFailure(error) {
			let now = Date()
			if let stored = snapshot.page(href: path, now: now) { return stored }
			guard let alternative, let stored = snapshot.page(href: alternative, now: now) else { throw error }
			return stored
		}
	}

	private func reconcileShareTargets(against page: ReadlistPage) {
		guard shareTargetReconciliation == nil else { return }
		shareTargetReconciliation = Task {
			defer { shareTargetReconciliation = nil }
			await rewriteUnadvertisedShareTargets(against: page)
		}
	}

	private func rewriteUnadvertisedShareTargets(against page: ReadlistPage) async {
		guard let shareTarget, !page.readlists.isEmpty else { return }
		let advertised = page.readlists.map(\.href)
		let mainline = [page.rootHref].compactMap { $0 }
		for href in shareTarget.hrefs where !advertised.contains(where: { Href.matches($0, anyOf: [href], baseURL: api.baseURL) }) {
			guard let followed = try? await api.followReadlist(path: href), shareTarget.hrefs.contains(href) else { continue }
			objectWillChange.send()
			let landed = followed.redirectChain + [followed.currentReadlistHref].compactMap { $0 }
			shareTarget.remove(href: href)
			if let match = page.readlists.first(where: { Href.matches($0.href, anyOf: landed, baseURL: api.baseURL) }),
				!Href.matches(match.href, anyOf: mainline, baseURL: api.baseURL) {
				shareTarget.add(href: match.href)
			}
		}
	}

	private func beginRead() -> Int {
		readsStarted += 1
		readsInFlight += 1
		return readsStarted
	}

	private func endRead() {
		readsInFlight -= 1
	}

	private func fetchFirstPage() async {
		let generation = tabGeneration
		let read = beginRead()
		defer { endRead() }
		errorText = nil
		// A locked account's reads still succeed, so a fresh load reconciles a
		// stale refusal banner (e.g. after verifying elsewhere): clear it here,
		// then re-surface it only if a later write (e.g. mark-as-read) is refused.
		messages = []
		do {
			let page = try await loadList(path: currentTabHref)
			guard tabUnchanged(since: generation) else { return }
			replace(with: page, deeperPages: [], read: read)
		} catch {
			guard tabUnchanged(since: generation) else { return }
			handle(error)
		}
	}

	func loadMore() async {
		guard let next = nextHref, !isLoadingMore else { return }
		let generation = tabGeneration
		let listVersion = readApplied
		isLoadingMore = true
		do {
			let page = try await loadList(path: next)
			if tabUnchanged(since: generation), listVersion == readApplied { apply(page, replacing: false) }
		} catch {
			if tabUnchanged(since: generation) { handle(error) }
		}
		if tabUnchanged(since: generation) { isLoadingMore = false }
	}

	/// Invokes an advertised action via the action's own href/method/type/fields
	/// through the generic invoker. The client supplies no field knowledge: every
	/// declared field's server-suggested `value` is posted, so a bare invocation is
	/// sufficient — `update-status` carries its target status as the field `value`,
	/// not a client constant. On success the list converges to whatever collection
	/// the server drove the invoke back to — the post-action truth, carrying changes
	/// made elsewhere (an item marked unread on the website appears right here). A
	/// failure surfaces the error and leaves the current list in place; there is no
	/// optimistic removal to roll back.
	func invoke(_ action: SirenAction) async {
		let generation = tabGeneration
		let read = beginRead()
		defer { endRead() }
		do {
			let page = try await api.invoke(action: action)
			guard tabUnchanged(since: generation) else { return }
			if action.name == "set-home-readlist", let page {
				snapshot.save(page, href: page.currentTabHref, savedAt: Date())
				if let label = page.browseReadlists.first(where: { $0.isCurrent && $0.href == page.homeHref })?.label {
					homeStatus = CatalogFormat.readingListHomeReadlistSet(label: label)
				}
			}
			await adopt(page, read: read)
		} catch {
			handle(error)
		}
	}

	/// Reconciles the list after the reader reports a status change from inside the
	/// webview. The reader's own POST answers where no Siren body is available and
	/// the client cannot see which direction the toggle went, so it does not infer
	/// "read" and drop a row — it re-reads the collection and adopts the server's
	/// truth, which also brings in whatever changed elsewhere (e.g. an item marked
	/// unread on the website).
	func readerStatusChanged() async {
		await reloadAndAdopt()
	}

	/// Re-reads the list when the app returns to the foreground, so changes made
	/// while away — a share-sheet save, an item marked unread on the website —
	/// appear without pull-to-refresh. Gated on a completed first load: at launch
	/// the `.task` load owns the fetch and this is a no-op. A deep-scrolled list
	/// is re-read only when the share extension has recorded a save the list has
	/// not shown — the one change worth the same first-page reset (and viewport
	/// yank) a pull-to-refresh performs; every other deep-scrolled return stays
	/// zero-network and holds the reader's position.
	func handleForeground() async {
		objectWillChange.send()
		isInForeground = true
		restartProcessingRefresh()
		guard hasLoadedOnce, !isLoading else { return }
		if pagesHeld > 1 {
			guard unseenSave?.exists == true, !isLoadingMore else { return }
			await refresh()
		} else {
			await reloadAndAdopt()
		}
	}

	func handleBackground() {
		isInForeground = false
		processingRefresh?.cancel()
	}

	private func restartProcessingRefresh() {
		processingRefresh?.cancel()
		guard isInForeground, !isOffline else { return }
		processingRefresh = Task { await refreshProcessingRows() }
	}

	private func refreshProcessingRows() async {
		var stalled: Set<String> = []
		while true {
			let due = articles.compactMap(\.processing).filter { !stalled.contains($0.refreshHref) }
			guard let wait = due.map(\.refreshAfterSeconds).min() else { return }
			guard (try? await pauseBeforeRefresh(wait)) != nil else { return }
			let answers = await fetchProcessingRows(hrefs: due.map(\.refreshHref))
			guard !Task.isCancelled else { return }
			for answer in answers {
				switch answer.result {
				case let .success(article):
					if !replaceRow(with: article, fetchedFrom: answer.href) { stalled.insert(answer.href) }
				case .failure(APIError.unauthorized), .failure(APIError.noToken):
					return handle(APIError.unauthorized)
				case let .failure(error):
					stalled.insert(answer.href)
					reportProcessingRefreshFailure(Self.failureName(error))
				}
			}
		}
	}

	private func fetchProcessingRows(hrefs: [String]) async -> [(href: String, result: Result<Article, Error>)] {
		let api = api
		return await withTaskGroup(of: (href: String, result: Result<Article, Error>).self) { group in
			for href in hrefs {
				group.addTask {
					do {
						return (href, .success(try await api.loadArticle(href: href)))
					} catch {
						return (href, .failure(error))
					}
				}
			}
			var answers: [(href: String, result: Result<Article, Error>)] = []
			for await answer in group { answers.append(answer) }
			return answers
		}
	}

	private func replaceRow(with article: Article, fetchedFrom href: String) -> Bool {
		guard let index = articles.firstIndex(where: { $0.id == article.id && $0.refreshHref == href }) else {
			return false
		}
		articles[index] = article.keepingEstimate(shownBy: articles[index])
		stampProcessing(of: [article])
		return true
	}

	private func stampProcessing(of rows: [Article]) {
		let stamp = now()
		for row in rows where row.processing?.estimate != nil { processingReceivedAt[row.id] = stamp }
	}

	private static func failureName(_ error: Error) -> String {
		guard let apiError = error as? APIError else { return String(describing: type(of: error)) }
		return String(String(describing: apiError).prefix { $0 != "(" })
	}

	/// Probes the server when the in-app web sheet closes, so a session the
	/// sheet's own page just killed is discovered immediately. The sheet can host
	/// the account page, whose delete-account flow destroys every session and
	/// revokes every OAuth token server-side, and nothing else fires promptly
	/// after that: the scene never leaves `.active` for an in-app sheet, and the
	/// foreground converge is zero-network for a paginated list with no pending
	/// share-sheet save — so without this probe the app would keep showing the
	/// deleted account's cached list until some later call happened to 401. The
	/// probe therefore always hits the network (no pagination gate, unlike the
	/// foreground re-read): against a dead session it 401s, the refresh fails on
	/// the revoked token, and the failure funnels into the existing
	/// `onSessionExpired` sign-out — clearing the TokenStore and the cached UI. A
	/// live session pays a re-read, which doubles as the same reconciliation the
	/// foreground performs.
	func handleWebSheetDismissal() async {
		await reloadAndAdopt()
	}

	private func adopt(_ page: ReadlistPage?, read: Int) async {
		guard let page else { return await reloadAndAdopt() }
		await adopt(firstPage: page, read: read)
	}

	private func adopt(firstPage: ReadlistPage, read: Int) async {
		let generation = tabGeneration
		var deeperPages: [ReadlistPage] = []
		var hopFailure: Error?
		while deeperPages.count + 1 < pagesHeld, let next = (deeperPages.last ?? firstPage).nextHref {
			do {
				let page = try await loadList(path: next)
				guard tabUnchanged(since: generation) else { return }
				deeperPages.append(page)
			} catch {
				guard tabUnchanged(since: generation) else { return }
				hopFailure = error
				break
			}
		}
		guard replace(with: firstPage, deeperPages: deeperPages, read: read) else { return }
		if let hopFailure { handle(hopFailure) }
	}

	@discardableResult
	private func replace(with firstPage: ReadlistPage, deeperPages: [ReadlistPage], read: Int) -> Bool {
		guard read > readApplied else { return false }
		readApplied = read
		apply(firstPage, replacing: true)
		for page in deeperPages { apply(page, replacing: false) }
		return true
	}

	private func reloadAndAdopt() async {
		let generation = tabGeneration
		let read = beginRead()
		defer { endRead() }
		do {
			let page = try await loadList(path: currentTabHref)
			guard tabUnchanged(since: generation) else { return }
			await adopt(firstPage: page, read: read)
		} catch {
			guard tabUnchanged(since: generation) else { return }
			handle(error)
		}
	}

	/// Opens the reader for a tapped row. A row whose server response carries no
	/// usable read link is read-only, so this is a no-op for it — no sheet opens.
	/// The sheet is presented immediately; the session cookie is minted inside it.
	///
	/// The server `read` link is the same href every client follows; the app appends
	/// `?platform=ios` here so the server renders the reader chromeless inside the
	/// WKWebView, where the native list is the chrome. An href the client can't
	/// resolve or re-encode with the parameter is treated as absent (read-only row).
	func openReader(for article: Article) {
		guard let readerURL = ReaderRequest.url(readHref: article.readHref, baseURL: api.baseURL) else { return }
		readerPresentation = ReaderPresentation(
			readerURL: readerURL,
			articleId: article.id,
			contentState: manifest.contentState(articleId: article.id) ?? article.contentState
		)
	}

	/// Follows a navigable collection-level link (e.g. the `account` link) by opening
	/// its resolved href in the same in-app web view the reader uses. A link the
	/// client can't resolve (missing or foreign-scheme href) is a no-op, so an
	/// unactionable link advertised by the server never opens a blank sheet.
	///
	/// The href is the server's own; the app appends its app-shell marker so the
	/// server knows the page is hosted in the deep-link-intercepting sheet and may
	/// answer with a `readplace://` control. An href that can't be re-encoded with
	/// the marker is treated as absent, exactly like one that can't be resolved.
	func open(link: SirenLink) {
		guard let href = link.href,
			let url = Href.resolve(href, baseURL: api.baseURL),
			let shellURL = Href.appending(AppConfig.appShellQueryItem, to: url)
		else { return }
		readerPresentation = ReaderPresentation(readerURL: shellURL, articleId: nil, contentState: nil)
	}

	@discardableResult
	func captureBlockedArticle(with captor: HTMLCapturing) async -> CaptureEnding {
		guard let articleId = readerPresentation?.articleId,
			let article = articles.first(where: { $0.id == articleId }),
			let url = URL(string: article.url)
		else { return .notCopied }
		do {
			let outcome = try await HealBlockedArticle(api: api, captor: captor).run(url: url, trigger: .manual)
			if let failureText = outcome.failureText {
				errorText = failureText
			} else {
				await reloadAndAdopt()
			}
			return outcome.ending
		} catch {
			handle(error)
			return .notCopied
		}
	}

	func claimAutomaticCapture() -> Bool {
		guard let row = openRow else { return false }
		return automaticCaptureAttempts.claim(articleId: row.articleId)
	}

	@discardableResult
	func captureArticleAutomatically(with captor: HTMLCapturing) async -> CaptureEnding {
		guard let row = openRow else { return .notCopied }
		do {
			let outcome = try await HealBlockedArticle(api: api, captor: captor).run(url: row.url, trigger: .automatic)
			if let failureText = outcome.failureText {
				reportAutomaticCaptureFailure(failureText)
			} else {
				await reloadAndAdopt()
			}
			return outcome.ending
		} catch {
			switch error {
			case APIError.unauthorized, APIError.noToken:
				handle(error)
			default:
				reportAutomaticCaptureFailure("request failed")
			}
			return .notCopied
		}
	}

	private var openRow: (articleId: String, url: URL)? {
		guard let articleId = readerPresentation?.articleId,
			let article = articles.first(where: { $0.id == articleId }),
			let url = URL(string: article.url)
		else { return nil }
		return (articleId, url)
	}

	func drainStagedUploads(with captor: HTMLCapturing) async {
		guard let jobs, !isDrainingUploads else { return }
		isDrainingUploads = true
		defer { isDrainingUploads = false }
		await DrainUploadJobs(api: api, captor: captor, jobs: jobs).run()
	}

	var offlineDownloadHref: String? { tabs.first?.href }

	var offlineDownloadResume: OfflineDownloadRun? {
		offlineDownload == nil ? manifest.incompleteRun : nil
	}

	func isAvailableOffline(_ article: Article) -> Bool {
		manifest.isAvailableOffline(article)
	}

	func dismissOfflineDownloadResume() {
		manifest.forgetRun()
	}

	@discardableResult
	func downloadUnreadOffline(with prefetchers: [ReaderPrefetching]) -> Task<Void, Never>? {
		guard offlineDownload == nil, let href = offlineDownloadHref else { return nil }
		let expectedTotal = manifest.run?.total ?? 0
		offlineDownload = OfflineDownloadProgress(completed: 0, total: expectedTotal, failed: 0)
		let download = DownloadUnreadOffline(
			api: api,
			prefetchers: prefetchers,
			sessionAction: sessionAction,
			manifest: manifest,
			snapshot: snapshot,
			pause: pauseBeforeRefresh,
			now: now
		)
		backgroundTime.begin()
		let task = Task {
			defer {
				offlineDownload = nil
				offlineDownloadTask = nil
				backgroundTime.end()
			}
			do {
				let outcome = try await download.run(from: href, expectedTotal: expectedTotal) { self.offlineDownload = $0 }
				if let failureText = outcome.failureText { errorText = failureText }
			} catch {
				handle(error)
			}
		}
		offlineDownloadTask = task
		return task
	}

	func cancelOfflineDownload() {
		offlineDownloadTask?.cancel()
	}

	func stopOfflineDownload() async {
		let running = offlineDownloadTask
		running?.cancel()
		await running?.value
	}

	func mintBrowserHandoff() async throws -> String {
		try await api.mintBrowserHandoff(action: handoffAction)
	}

	/// Mints the cookie session the reader webview needs from the current bearer.
	func mintReaderSession() async -> ReaderSessionMint {
		do {
			return .minted(try await api.bootstrapSession(action: sessionAction))
		} catch where Task.isCancelled {
			return .superseded
		} catch let error where OfflineReading.isTransportFailure(error) {
			return .offline
		} catch {
			handle(error)
			return .failed
		}
	}

	/// Applies a loaded page to the list. A replacing load (first page, refresh, or
	/// a post-action collection) becomes the whole list. A paginated load appends
	/// the rows the list doesn't already hold.
	private func apply(_ page: ReadlistPage, replacing: Bool) {
		if replacing {
			let shown = articles.reduce(into: [String: Article]()) { $0[$1.id] = $1 }
			articles = page.articles.map { $0.keepingEstimate(shownBy: shown[$0.id]) }
			stampProcessing(of: page.articles)
			pagesHeld = 1
			// A fresh successful collection reconciles transient banners: a stale
			// write-refusal (e.g. a since-verified locked account) or error is cleared
			// here, re-surfacing only if a later write is refused.
			messages = []
			errorText = nil
			// The list now holds first-page server truth, so any share-sheet save
			// recorded up to this point has been shown — including one saved before
			// a cold launch, which the launch load itself surfaces.
			if !page.isStoredCopy {
				unseenSave?.clear()
				lastViewed.remember(homeHref: page.homeHref, currentTabHref: page.currentTabHref)
			}
		} else {
			let existing = Set(articles.map(\.id))
			let added = page.articles.filter { !existing.contains($0.id) }
			articles += added
			stampProcessing(of: added)
			pagesHeld += 1
		}
		if page.isStoredCopy { errorText = OfflineReading.bannerText }
		contentBannerText = page.isStoredCopy ? OfflineReading.listContentBannerText(states: shownContentStates()) : nil
		if replacing { isOffline = page.isStoredCopy }
		hasLoadedOnce = true
		nextHref = page.nextHref
		hasMore = page.nextHref != nil
		// The toolbar is sourced from the current collection (a replacing load). A
		// paginated page only appends rows, so it neither clears the controls when it
		// advertises none nor flaps them to a page-scoped set — the first page owns
		// the toolbar for the whole scroll.
		if replacing {
			applyToolbar(page)
			sessionAction = page.action(named: "create-session")
			handoffAction = page.action(named: "create-browser-handoff")
			rootHref = page.rootHref
			homeHref = page.homeHref
			setHomeAction = page.isStoredCopy ? nil : page.action(named: "set-home-readlist")
			tabs = page.tabs
			readlists = page.browseReadlists
			filingReadlists = page.readlists
			appearance = page.appearance
			hint = page.hint.flatMap { hint in
				Href.resolve(hint.link.href, baseURL: api.baseURL).map {
					ReadlistHint(text: hint.text, linkLabel: hint.link.label, url: $0)
				}
			}
			if let current = page.currentTabHref {
				currentTabHref = current
				selectedTabHref = current
			}
			if let current = page.currentReadlistHref {
				selectedReadlistHref = current
				lastViewed.remember(href: current)
				lastViewed.remember(landingTabHref: page.tabs.first?.href)
			}
		}
		warningText = page.warning?.message
		restartProcessingRefresh()
	}

	private func shownContentStates() -> Set<ContentState> {
		Set(articles.flatMap { [manifest.contentState(articleId: $0.id), $0.contentState].compactMap { $0 } })
	}

	/// Derives the toolbar from a page's advertised affordances: a client-derived
	/// subset — each one the client can present as a toolbar control, dropping the
	/// rest by their presentation (a structural navigation link the client follows
	/// itself for pagination/identity, or a capture-only save reachable only via
	/// the Share Sheet) — not by name-gating a known capability. The client-side
	/// add (+) control is always appended so the reading list can reach the Share
	/// help regardless of what the server advertised. Because that + is client-owned,
	/// a same-token server affordance is dropped first (via the single isAddLinksHelp
	/// source), so the injected control stays canonical and a server that re-advertises
	/// add-links-help never renders a duplicate +.
	private func applyToolbar(_ page: ReadlistPage) {
		let serverControls = page.affordances.filter {
			$0.isToolbarControl && !Affordance.isAddLinksHelp($0.token)
		}
		collectionAffordances = serverControls + [Self.addLinksHelp]
	}

	private func handle(_ error: Error) {
		switch error {
		case APIError.unauthorized, APIError.noToken:
			cancelOfflineDownload()
			onSessionExpired()
		case let APIError.refused(messages) where !messages.isEmpty:
			self.messages = messages
		case _ where OfflineReading.isTransportFailure(error):
			isOffline = true
			errorText = OfflineReading.bannerText
		default:
			errorText = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
		}
	}
}

/// What the in-app web sheet needs to present a server URL: the resolved URL and,
/// for a reader opened from a row, that row's id. A navigable collection link
/// (e.g. `save`) carries no row, so `articleId` is nil. `Identifiable` drives
/// `.sheet(item:)`; the id falls back to the URL so a row-less sheet is still
/// uniquely presentable.
struct ReaderPresentation: Identifiable {
	let readerURL: URL
	let articleId: String?
	let contentState: ContentState?
	var id: String { articleId ?? readerURL.absoluteString }
}

private extension Article {
	func keepingEstimate(shownBy previous: Article?) -> Article {
		guard let processing, processing.estimate == nil, let estimate = previous?.processing?.estimate else {
			return self
		}
		var kept = self
		kept.processing = ArticleProcessing(
			label: processing.label,
			estimate: estimate,
			refreshHref: processing.refreshHref,
			refreshAfterSeconds: processing.refreshAfterSeconds
		)
		return kept
	}
}

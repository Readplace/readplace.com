import Combine
import XCTest
@testable import Readplace

@MainActor
final class ReadingListViewModelTests: XCTestCase {
	override func setUp() {
		super.setUp()
		StubURLProtocol.reset()
	}

	private func makeViewModel(
		store: TokenStore,
		jobs: UploadJobStore? = nil,
		unseenSave: UnseenSave? = nil,
		defaults: UserDefaults = TestSupport.ephemeralDefaults(),
		shareContainer: AppGroupContainer? = AppGroupContainer(url: TestSupport.temporaryContainer()),
		sessionConfiguration: URLSessionConfiguration = TestSupport.stubbedConfiguration(),
		offlineContainer: AppGroupContainer = AppGroupContainer(url: TestSupport.temporaryContainer()),
		backgroundTime: BackgroundTimeKeeping? = nil,
		reportAutomaticCaptureFailure: @escaping (String) -> Void = { _ in },
		now: @escaping () -> Date = { Date() },
		pause: FakeRefreshPause? = nil,
		reportProcessingRefreshFailure: @escaping (String) -> Void = { _ in },
		onSessionExpired: @escaping () -> Void = {}
	) -> ReadingListViewModel {
		let pause = pause ?? FakeRefreshPause(.immediate)
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL,
			store: store,
			nativeUserAgent: TestSupport.nativeUserAgent,
			sessionConfiguration: sessionConfiguration
		)
		return ReadingListViewModel(
			api: api,
			jobs: jobs,
			unseenSave: unseenSave,
			shareTarget: shareContainer.map(ShareTarget.init(container:)),
			lastViewed: LastViewedReadlist(defaults: defaults),
			snapshot: OfflineReadlistSnapshot(container: offlineContainer),
			manifest: OfflineDownloadManifest(container: offlineContainer),
			backgroundTime: backgroundTime ?? FakeBackgroundTime(),
			automaticCaptureAttempts: AutomaticCaptureAttempts(defaults: defaults),
			reportAutomaticCaptureFailure: reportAutomaticCaptureFailure,
			now: now,
			pauseBeforeRefresh: { try await pause.pause($0) },
			reportProcessingRefreshFailure: reportProcessingRefreshFailure,
			onSessionExpired: onSessionExpired
		)
	}

	private func tickTheBoxOnScreen(
		_ viewModel: ReadingListViewModel,
		file: StaticString = #filePath,
		line: UInt = #line
	) throws {
		let readlist = try XCTUnwrap(
			viewModel.sharedArticlesDrop?.choice,
			"the readlist on screen must offer a box the reader can tick",
			file: file,
			line: line
		)
		viewModel.toggleSharedArticlesDrop(into: readlist)
	}

	// MARK: - Add-links help (client-side)

	func testAddLinksHelpURLIsTheClientHeldHelpPathWithTheAppShellMarker() {
		// The + control opens the help page at a path the client holds, resolved
		// against the API base — not a link discovered from the server — so it is
		// available before (and regardless of) any readlist load. It carries the
		// app-shell marker so the server serves it chromeless, with the deep-link
		// back to the native list this sheet intercepts.
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		XCTAssertEqual(
			viewModel.addLinksHelpURL?.absoluteString,
			"\(AppConfig.serverBaseURL)/help/add-links?shell=app"
		)
	}

	/// A locked account: the readlist loads, but invoking a collection action is refused
	/// with a server-authored message.
	private func lockedAccountHandler() -> (URLRequest, Data) -> StubURLProtocol.Stub {
		return { request, _ in
			let path = request.url?.path ?? ""
			switch path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue/purge":
				return .json(403, Fixtures.accountLockedError())
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}
	}

	private let purgeAction = SirenAction(
		name: "purge-all", href: "/queue/purge", method: "POST", title: "Purge", type: nil, fields: nil
	)

	func testRefusedCollectionInvokeSurfacesServerMessages() async {
		StubURLProtocol.setHandler(lockedAccountHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()
		await viewModel.invoke(purgeAction)

		XCTAssertEqual(viewModel.messages.first?.type, "warning")
		XCTAssertEqual(viewModel.messages.first?.content.type, "text/html")
		XCTAssertTrue(
			viewModel.messages.first?.content.body.contains("readplace+verification@readplace.com") ?? false,
			"the refusal message names the address to email"
		)
	}

	func testSuccessfulRefreshClearsStaleRefusalBanner() async {
		StubURLProtocol.setHandler(lockedAccountHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()
		await viewModel.invoke(purgeAction)
		XCTAssertFalse(viewModel.messages.isEmpty, "precondition: a refused invoke shows the banner")

		await viewModel.refresh()

		XCTAssertTrue(
			viewModel.messages.isEmpty,
			"a locked account's reads still succeed, so a fresh load reconciles the stale banner"
		)
	}

	// MARK: - Save affordance gating

	func testToolbarSurfacesOnlyTheClientAddControlForADefaultCollection() async {
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		XCTAssertEqual(
			viewModel.collectionAffordances.map(\.token), ["add-links-help"],
			"the client-side + control is present before any response advertises affordances"
		)

		await viewModel.refresh()

		XCTAssertEqual(
			viewModel.collectionAffordances.map(\.token), ["add-links-help"],
			"the server's collection actions — save-article, the capture-only save-content, and the field-requiring search — are all dropped client-side, leaving only the client + control"
		)
		XCTAssertFalse(
			viewModel.collectionAffordances.contains { $0.token == "save-article" },
			"the server-advertised save-article is ignored: saving a URL is a Share-Sheet capability, not a toolbar control"
		)
	}

	func testAdoptsTheServersAppearancePreferenceOnAReplacingLoad() async {
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(
					200,
					Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], appearanceJSON: "\"dark\"")
				)
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(viewModel.appearance, "dark")
	}

	nonisolated private static func collection(hintHref: String?) -> String {
		let plain = Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")])
		guard let hintHref else { return plain }
		return plain.replacingOccurrences(
			of: "\"pageSize\": 20",
			with: "\"pageSize\": 20, \"hint\": { \"text\": \"Older saves stay elsewhere.\", \"link\": { \"label\": \"Open on the web\", \"href\": \"\(hintHref)\" } }"
		)
	}

	func testShowsTheHintOfTheReadlistOnScreenAndClearsItOnAReadlistWithoutOne() async {
		StubURLProtocol.setHandler { request, _ in
			switch (request.url?.path, request.url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", "queue=work"):
				return .json(200, Self.collection(hintHref: nil))
			case ("/queue", _):
				return .json(200, Self.collection(hintHref: "/queue"))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(viewModel.hint?.text, "Older saves stay elsewhere.")
		XCTAssertEqual(viewModel.hint?.linkLabel, "Open on the web")
		XCTAssertEqual(viewModel.hint?.url.absoluteString, "\(AppConfig.serverBaseURL)/queue", "the hint's href resolves against the API base URL into an absolute URL the browser can open")

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertNil(viewModel.hint, "a readlist without a hint shows none")
	}

	func testShowsNoHintWhenItsLinkCannotBeResolved() async {
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Self.collection(hintHref: "ftp://example.com/queue"))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertNil(viewModel.hint, "a hint whose link cannot be opened is not shown")
	}

	func testToolbarKeepsExactlyOneAddControlWhenTheServerAlsoAdvertisesAddLinksHelp() async {
		// The + is now client-owned and always injected. Should the server ever
		// re-advertise add-links-help (a rollback of the server change, or another
		// surface re-adding it), the client drops the server's same-token affordance so
		// the toolbar renders exactly one + — the client's canonical one — never a
		// duplicate. The server's advertised href differs so the survivor is identifiable.
		let serverAddLinksHelp = """
			,{ "rel": ["add-links-help"], "href": "/help/legacy-add-links", "title": "Old help" }
			"""
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], extraLinks: serverAddLinksHelp))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		let addControls = viewModel.collectionAffordances.filter { $0.token == "add-links-help" }
		XCTAssertEqual(
			addControls.count, 1,
			"a server-advertised add-links-help is de-duped against the client-injected + — exactly one renders, never a duplicate"
		)
		XCTAssertEqual(
			addControls.first?.link?.href, AppConfig.addLinksHelpPath,
			"the surviving + is the client's canonical control (its own help path), not the server's advertised href"
		)
	}

	func testToolbarDropsSearchBecauseItIsNotInvokableByABareControl() async {
		// The real server advertises `search` with fields the user must fill and no
		// pre-filled value; iOS has no query UI for it, so the client must not surface
		// a control it cannot actually invoke (it would just open /queue in a webview).
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertFalse(
			viewModel.collectionAffordances.contains { $0.token == "search" },
			"a field-requiring action with no server value is not surfaced as a toolbar control"
		)
	}

	func testToolbarExcludesCaptureOnlySavesAndStructuralLinks() async {
		// A collection carrying a navigable `save` link, structural `prev`/`next`
		// pagination links, and the capture-only saves: only the controls the client
		// can present as toolbar buttons survive. The structural rels the client
		// follows itself for pagination/identity never become user controls.
		let extraLinks = """
			,{ "rel": ["save"], "href": "/save", "title": "Save a link" }
			,{ "rel": ["prev"], "href": "/queue?page=0" }
			,{ "rel": ["next"], "href": "/queue?page=2" }
			"""
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], extraLinks: extraLinks))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(
			viewModel.collectionAffordances.map(\.token),
			["save", "add-links-help"],
			"save-article, capture-only saves, the field-requiring search, and structural rels (self/root/prev/next) never render; a navigable save link does, and the client + control is always appended"
		)
	}

	func testToolbarRendersWhateverActionsTheServerOffers() async {
		// A server advertising only a single bare-invokable action still drives a
		// control — the loop never gates on whether a known save action is present.
		let futureOnly = """
		{ "name": "purge-all", "title": "Purge", "href": "/queue/purge", "method": "POST" }
		"""
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], actionsJSON: futureOnly))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(
			viewModel.collectionAffordances.compactMap(\.action).map(\.name), ["purge-all"],
			"a server offering an unknown bare-invokable action still renders its advertised controls"
		)
	}

	func testToolbarTracksTheCurrentResponsesAffordances() async {
		let futureOnly = """
		{ "name": "purge-all", "title": "Purge", "href": "/queue/purge", "method": "POST" }
		"""
		var readlistGETs = 0
		StubURLProtocol.setHandler { request, _ in
			let path = request.url?.path ?? ""
			switch path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				readlistGETs += 1
				return readlistGETs == 1
					? .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], actionsJSON: futureOnly))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()
		XCTAssertEqual(
			viewModel.collectionAffordances.map(\.token), ["add-links-help"],
			"precondition: the first collection advertises no toolbar-presentable server action, so only the client + control shows"
		)

		await viewModel.refresh()

		XCTAssertEqual(
			viewModel.collectionAffordances.compactMap(\.action).map(\.name), ["purge-all"],
			"the toolbar reflects the current response: a later collection's bare-invokable action renders alongside the client + control"
		)
	}

	func testLoadMoreRetainsTheFirstPageToolbarWhenAPaginatedPageAdvertisesNoActions() async throws {
		// A paginated (load-more) page only appends rows. When it advertises no
		// collection actions, the toolbar must neither clear nor flap to a page-scoped
		// set: the first page owns the toolbar for the whole scroll, so the controls
		// it discovered survive the load-more.
		let nextLink = """
			,{ "rel": ["next"], "href": "/queue?page=2" }
			"""
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query?.contains("page=2") == true:
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a2")], page: 2, actionsJSON: ""))
			case ("/queue", _):
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], extraLinks: nextLink))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()
		let firstPageToolbar = viewModel.collectionAffordances.map(\.token)
		XCTAssertFalse(firstPageToolbar.isEmpty, "precondition: the first-page load owns a toolbar (the client + control)")

		await viewModel.loadMore()

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"], "the second page's rows are appended")
		XCTAssertEqual(
			viewModel.collectionAffordances.map(\.token), firstPageToolbar,
			"an actionless paginated page leaves the first-page toolbar in place — it does not clear it"
		)
	}

	func testInvokeCollectionSubmitsTheActionAndReloadsFromTheServer() async throws {
		var readlistGETs = 0
		StubURLProtocol.setHandler { request, _ in
			let path = request.url?.path ?? ""
			let method = request.httpMethod ?? "GET"
			switch (path, method) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue/purge", "POST"):
				return .redirect(to: "/queue")
			case ("/queue", _):
				readlistGETs += 1
				return readlistGETs == 1
					? .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
					: .json(200, Fixtures.collection(entitiesJSON: []))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"])

		let purge = SirenAction(name: "purge-all", href: "/queue/purge", method: "POST", title: "Purge", type: nil, fields: nil)
		await viewModel.invoke(purge)

		XCTAssertEqual(StubURLProtocol.records(path: "/queue/purge").first?.request.httpMethod, "POST")
		XCTAssertTrue(viewModel.articles.isEmpty, "the reload reflects the server's post-invoke state")
		XCTAssertNil(viewModel.readerPresentation, "an action is invoked, never opened in the web view")
		XCTAssertNil(viewModel.errorText)
	}

	func testInvokeCollectionSurfacesAServerErrorAndLeavesTheListInPlace() async {
		StubURLProtocol.setHandler { request, _ in
			let path = request.url?.path ?? ""
			switch path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue/purge":
				return .json(500, Fixtures.sirenError(code: "boom", message: "nope"))
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let purge = SirenAction(name: "purge-all", href: "/queue/purge", method: "POST", title: "Purge", type: nil, fields: nil)
		await viewModel.invoke(purge)

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"], "a failed collection invoke leaves the current list")
		XCTAssertNotNil(viewModel.errorText)
	}

	func testInvokeCollectionFallsBackToAFreshLoadWhenTheResponseIsNoCollection() async {
		// A collection action whose 2xx response is not a Siren collection (a 204, or
		// a redirect to an HTML confirmation) carries no collection to adopt, so the
		// view model re-lists from the entry point to reflect the new server state.
		var readlistGETs = 0
		StubURLProtocol.setHandler { request, _ in
			let path = request.url?.path ?? ""
			switch path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue/purge":
				return StubURLProtocol.Stub(status: 204)
			case "/queue":
				readlistGETs += 1
				return readlistGETs == 1
					? .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
					: .json(200, Fixtures.collection(entitiesJSON: []))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"])

		let purge = SirenAction(name: "purge-all", href: "/queue/purge", method: "POST", title: "Purge", type: nil, fields: nil)
		await viewModel.invoke(purge)

		XCTAssertEqual(readlistGETs, 2, "with no collection to adopt, the invoke falls back to a fresh first-page load")
		XCTAssertTrue(viewModel.articles.isEmpty, "the fallback reload reflects the server's post-invoke state")
		XCTAssertNil(viewModel.errorText)
	}

	func testOpenLinkPublishesAWebSheetWithNoRowAttached() {
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		viewModel.open(link: SirenLink(rel: ["save"], href: "/save", title: "Save a link"))

		let presentation = viewModel.readerPresentation
		XCTAssertEqual(presentation?.readerURL.absoluteString, "\(AppConfig.serverBaseURL)/save?shell=app")
		XCTAssertNil(presentation?.articleId, "a navigable collection link is not tied to a row")
	}

	/// The server publishes the account href already carrying `?platform=ios`; the
	/// app adds its own capability marker on top, so the page comes back chromeless
	/// with a deep link the sheet can execute. Both markers must survive.
	func testOpenLinkKeepsTheServersOwnQueryAndAddsTheAppShellMarker() {
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		viewModel.open(link: SirenLink(rel: ["account"], href: "/account?platform=ios", title: "Account"))

		XCTAssertEqual(
			viewModel.readerPresentation?.readerURL.absoluteString,
			"\(AppConfig.serverBaseURL)/account?platform=ios&shell=app"
		)
	}

	func testOpeningASourceEmailShowsItInTheSignedInWebSheetAndClosingKeepsTheList() async throws {
		let row = """
		{ "class": ["article"], "rel": ["item"],
			"properties": { "id": "a1", "url": "https://example.com/a1", "via": { "label": "From letters@coastal.example" } },
			"links": [
				{ "rel": ["read"], "href": "/queue/a1/view" },
				{ "rel": ["source-email"], "href": "/inbox/e1?utm_source=app-card", "type": "text/html" }
			] }
		"""
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: [row])) }
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let article = try XCTUnwrap(viewModel.articles.first)
		let link = try XCTUnwrap(ArticleRowVia(article: article, isOffline: viewModel.isOffline)?.sourceEmailLink)

		viewModel.open(link: link)

		XCTAssertEqual(
			viewModel.readerPresentation?.readerURL.absoluteString,
			"\(AppConfig.serverBaseURL)/inbox/e1?utm_source=app-card&shell=app"
		)
		XCTAssertNil(viewModel.readerPresentation?.articleId, "the sheet shows the email, not the row's reader")

		viewModel.readerPresentation = nil
		await viewModel.handleWebSheetDismissal()

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"])
		XCTAssertNil(viewModel.errorText)
	}

	func testOpenLinkIsANoOpForAForeignSchemeHref() {
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		viewModel.open(link: SirenLink(rel: ["save"], href: "mailto:hi@example.com", title: nil))

		XCTAssertNil(viewModel.readerPresentation, "an href the client can't resolve never opens a blank sheet")
	}

	private func readArticle(id: String) -> String {
		"""
		{ "class": ["article"], "rel": ["item"],
			"properties": { "id": "\(id)", "url": "https://example.com/\(id)", "status": "read", "isRead": true },
			"links": [{ "rel": ["read"], "href": "/queue/\(id)/view" }],
			"actions": [
				{ "name": "update-status", "title": "Mark as unread", "href": "/queue/\(id)/status?status=read", "method": "POST", "type": "application/x-www-form-urlencoded", "fields": [{ "name": "status", "type": "text", "value": "unread" }] }
			] }
		"""
	}

	private static let readTabLandingQuery = "landing=after-toggle"
	private static let readTabLanding = "/queue?\(readTabLandingQuery)"

	private func holding(
		_ handler: @escaping (URLRequest, Data) -> StubURLProtocol.Stub,
		requestsWhere shouldHold: @escaping (URLRequest) -> Bool,
		untilOneWhere releases: @escaping (URLRequest) -> Bool
	) -> (URLRequest, Data) -> StubURLProtocol.Stub {
		let gate = DispatchSemaphore(value: 0)
		return { request, body in
			var stub = handler(request, body)
			if shouldHold(request) { stub = stub.held(until: gate) }
			if releases(request) { stub = stub.releasing(gate) }
			return stub
		}
	}

	private func awaitRecordedRequests(_ count: Int) async {
		let deadline = Date().addingTimeInterval(2)
		while StubURLProtocol.records.count < count, Date() < deadline { await Task.yield() }
	}

	private func assertReleasedByTheOtherResponse(_ started: Date, file: StaticString = #filePath, line: UInt = #line) {
		XCTAssertLessThan(
			Date().timeIntervalSince(started), 1.5,
			"precondition: the held response was released by the Read tab's response, not by the hold's timeout",
			file: file, line: line
		)
	}

	private func isReadTabRequest(_ request: URLRequest) -> Bool {
		request.url?.path == "/queue" && (request.url?.query ?? "").contains("status=read")
	}

	private func tabbedReadlistHandler(
		readTabExtraLinks: String = "",
		readTabAfterStatusPost: [String]? = nil
	) -> (URLRequest, Data) -> StubURLProtocol.Stub {
		let unreadTab = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "u1"), Fixtures.article(id: "u2")],
			total: 2, tabsJSON: Fixtures.tabs(current: "unread")
		)
		let readEntities = [readArticle(id: "r1")]
		var statusPosted = false
		return { request, _ in
			let url = request.url
			if url?.path.hasSuffix("/status") == true {
				statusPosted = true
				return .redirect(to: (url?.query ?? "").contains("status=read") ? Self.readTabLanding : "/queue")
			}
			switch (url?.path, url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query.contains("status=read") || query.contains(Self.readTabLandingQuery):
				let entities = statusPosted ? (readTabAfterStatusPost ?? readEntities) : readEntities
				return .json(200, Fixtures.collection(
					entitiesJSON: entities, extraLinks: readTabExtraLinks, total: entities.count,
					tabsJSON: Fixtures.tabs(current: "read")
				))
			case ("/queue", _):
				return .json(200, unreadTab)
			default:
				return .json(404, "{}")
			}
		}
	}

	func testRefreshExposesTheServersTabsAndSelectsTheCurrentOne() async {
		StubURLProtocol.setHandler(tabbedReadlistHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		XCTAssertEqual(viewModel.tabs, [], "no tabs before a collection has loaded")
		XCTAssertNil(viewModel.selectedTabHref)

		await viewModel.refresh()

		XCTAssertEqual(viewModel.tabs.map(\.label), ["To Read", "Read"], "the tab set and labels are the server's, verbatim")
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=unread", "the entry point's collection decides the initial selection")
		XCTAssertEqual(
			viewModel.tabs.first(where: \.isCurrent)?.id, viewModel.selectedTabHref,
			"the selection is the current tab's identity, so a picker keyed on tab ids highlights it"
		)
	}

	func testSelectTabFollowsTheTabsHrefAndReplacesTheListAndItsPagination() async {
		let readNext = ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=read&page=2\" }"
		StubURLProtocol.setHandler(tabbedReadlistHandler(readTabExtraLinks: readNext))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["u1", "u2"])
		XCTAssertFalse(viewModel.hasMore, "precondition: the To Read tab fits on one page")

		await viewModel.select(tabHref: "/queue?status=read")

		let tabRequest = StubURLProtocol.records.last?.request.url
		XCTAssertEqual(tabRequest?.path, "/queue")
		XCTAssertEqual(tabRequest?.query, "status=read", "the tab's server-built href is followed as-is; the client builds no status query")
		XCTAssertEqual(viewModel.articles.map(\.id), ["r1"], "the tab's collection replaces the list")
		XCTAssertTrue(viewModel.hasMore, "pagination state is the new tab's: it advertises a next page")
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read", "the selection follows the response's current tab")

		await viewModel.loadMore()

		XCTAssertEqual(
			StubURLProtocol.records.last?.request.url?.query, "status=read&page=2",
			"load-more follows the new tab's next link, not the old tab's"
		)
	}

	func testSelectingTheTabAlreadyShownIsANoOp() async {
		StubURLProtocol.setHandler(tabbedReadlistHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let requestsAfterLoad = StubURLProtocol.records.count

		await viewModel.select(tabHref: "/queue?status=unread")

		XCTAssertEqual(StubURLProtocol.records.count, requestsAfterLoad, "re-selecting the tab already shown issues no request")
		XCTAssertEqual(viewModel.articles.map(\.id), ["u1", "u2"], "and leaves the list in place")
	}

	func testInvokeUpdateStatusOnTheReadTabStaysOnTheReadTab() async throws {
		StubURLProtocol.setHandler(tabbedReadlistHandler(readTabAfterStatusPost: [readArticle(id: "r2")]))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.select(tabHref: "/queue?status=read")
		XCTAssertEqual(viewModel.articles.map(\.id), ["r1"])

		let target = viewModel.articles[0]
		await viewModel.invoke(try updateStatusAction(of: target))

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["r2"],
			"the collection the mutation redirected to is adopted — the Read tab's, not the entry point's"
		)
		XCTAssertEqual(
			viewModel.selectedTabHref, "/queue?status=read",
			"the selection follows the adopted collection's current tab, so the app stays on Read"
		)
		XCTAssertNil(viewModel.errorText)
	}

	private func reReadAfterSelectingTheReadTab(
		_ reconcile: (ReadingListViewModel) async -> Void
	) async -> (path: String?, query: String?) {
		StubURLProtocol.setHandler(tabbedReadlistHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.select(tabHref: "/queue?status=read")
		let requestsBefore = StubURLProtocol.records.count

		await reconcile(viewModel)

		XCTAssertEqual(StubURLProtocol.records.count, requestsBefore + 1, "the reconciliation is exactly one re-read")
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read", "the selection survives the re-read")
		let url = StubURLProtocol.records.last?.request.url
		return (url?.path, url?.query)
	}

	func testReaderStatusChangedReReadsTheSelectedTab() async {
		let reRead = await reReadAfterSelectingTheReadTab { await $0.readerStatusChanged() }
		XCTAssertEqual(reRead.path, "/queue")
		XCTAssertEqual(reRead.query, "status=read", "the reader's status change re-reads the selected tab, not the entry point")
	}

	func testHandleForegroundReReadsTheSelectedTab() async {
		let reRead = await reReadAfterSelectingTheReadTab { await $0.handleForeground() }
		XCTAssertEqual(reRead.path, "/queue")
		XCTAssertEqual(reRead.query, "status=read", "the foreground converge re-reads the selected tab, not the entry point")
	}

	func testWebSheetDismissalReReadsTheSelectedTab() async {
		let reRead = await reReadAfterSelectingTheReadTab { await $0.handleWebSheetDismissal() }
		XCTAssertEqual(reRead.path, "/queue")
		XCTAssertEqual(reRead.query, "status=read", "the dismissal probe re-reads the selected tab, not the entry point")
	}

	func testALoadMoreInFlightWhenTheTabChangesNeverLandsUnderTheNewTab() async {
		let unreadNext = ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=unread&page=2\" }"
		let tabbed = tabbedReadlistHandler()
		StubURLProtocol.setHandler(holding({ request, body in
			let query = request.url?.query ?? ""
			if query.contains("page=2") {
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u3"), Fixtures.article(id: "u4")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=unread&page=3\" }",
					page: 2, tabsJSON: Fixtures.tabs(current: "unread")
				))
			}
			if request.url?.path == "/queue", !query.contains("status=read") {
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u1"), Fixtures.article(id: "u2")],
					extraLinks: unreadNext, total: 4, tabsJSON: Fixtures.tabs(current: "unread")
				))
			}
			return tabbed(request, body)
		}, requestsWhere: { ($0.url?.query ?? "").contains("page=2") }, untilOneWhere: isReadTabRequest))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["u1", "u2"])

		let requestsBefore = StubURLProtocol.records.count
		let started = Date()
		let more = Task { await viewModel.loadMore() }
		await awaitRecordedRequests(requestsBefore + 1)
		await viewModel.select(tabHref: "/queue?status=read")
		await more.value

		assertReleasedByTheOtherResponse(started)
		XCTAssertEqual(StubURLProtocol.records.count, requestsBefore + 2, "precondition: the To Read page request was in flight alongside the Read tab's")
		XCTAssertEqual(viewModel.articles.map(\.id), ["r1"], "the To Read page that landed late is discarded, not appended under the Read tab")
		XCTAssertFalse(viewModel.hasMore, "the discarded page's next link is not adopted either")
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read")
	}

	func testAFirstPageReadInFlightWhenTheTabChangesDoesNotSnapTheSelectionBack() async {
		var unreadReads = 0
		StubURLProtocol.setHandler(holding(tabbedReadlistHandler(), requestsWhere: { request in
			guard request.url?.path == "/queue", !(request.url?.query ?? "").contains("status=read") else { return false }
			unreadReads += 1
			return unreadReads > 1
		}, untilOneWhere: isReadTabRequest))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["u1", "u2"])

		let requestsBefore = StubURLProtocol.records.count
		let started = Date()
		let foreground = Task { await viewModel.handleForeground() }
		await awaitRecordedRequests(requestsBefore + 1)
		await viewModel.select(tabHref: "/queue?status=read")
		await foreground.value

		assertReleasedByTheOtherResponse(started)
		XCTAssertEqual(StubURLProtocol.records.count, requestsBefore + 2, "precondition: the foreground re-read was in flight alongside the Read tab's request")
		XCTAssertEqual(viewModel.articles.map(\.id), ["r1"], "the late To Read collection is discarded")
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read", "the selection the user made is not overridden by a superseded read")
		XCTAssertFalse(viewModel.isLoading, "the superseded read leaves the loading state to the load that replaced it")
	}

	func testAMutationInFlightWhenTheTabChangesDoesNotAdoptTheOldTabsCollection() async throws {
		StubURLProtocol.setHandler(holding(tabbedReadlistHandler(), requestsWhere: { request in
			request.url?.path == "/queue" && request.url?.query == nil
				&& StubURLProtocol.records.contains { $0.request.url?.path.hasSuffix("/status") == true }
		}, untilOneWhere: isReadTabRequest))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let target = viewModel.articles[0]
		let toggle = try updateStatusAction(of: target)

		let requestsBefore = StubURLProtocol.records.count
		let started = Date()
		let marked = Task { await viewModel.invoke(toggle) }
		await awaitRecordedRequests(requestsBefore + 2)
		await viewModel.select(tabHref: "/queue?status=read")
		await marked.value

		assertReleasedByTheOtherResponse(started)
		XCTAssertEqual(StubURLProtocol.records.count, requestsBefore + 3, "precondition: the mutation, its redirected re-list and the Read tab's request all went out")
		XCTAssertEqual(viewModel.articles.map(\.id), ["r1"], "the collection the mutation redirected to belongs to the tab the user left, so it is not adopted")
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read")
	}

	func testAStalePageLoadNeverBlocksTheNewTabsOwnPageLoad() async {
		let unreadNext = ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=unread&page=2\" }"
		let readNext = ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=read&page=2\" }"
		let isReadPageTwo: (URLRequest) -> Bool = { $0.url?.query == "status=read&page=2" }
		StubURLProtocol.setHandler(holding({ request, _ in
			let url = request.url
			switch (url?.path, url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", "status=unread&page=2"):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u3")], page: 2, tabsJSON: Fixtures.tabs(current: "unread")
				))
			case ("/queue", "status=read&page=2"):
				return .json(200, Fixtures.collection(
					entitiesJSON: [self.readArticle(id: "r2")], page: 2, tabsJSON: Fixtures.tabs(current: "read")
				))
			case ("/queue", let query) where query.contains("status=read"):
				return .json(200, Fixtures.collection(
					entitiesJSON: [self.readArticle(id: "r1")], extraLinks: readNext, total: 2,
					tabsJSON: Fixtures.tabs(current: "read")
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u1"), Fixtures.article(id: "u2")],
					extraLinks: unreadNext, total: 3, tabsJSON: Fixtures.tabs(current: "unread")
				))
			default:
				return .json(404, "{}")
			}
		}, requestsWhere: { $0.url?.query == "status=unread&page=2" }, untilOneWhere: isReadPageTwo))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["u1", "u2"])

		let requestsBefore = StubURLProtocol.records.count
		let started = Date()
		let stale = Task { await viewModel.loadMore() }
		await awaitRecordedRequests(requestsBefore + 1)
		await viewModel.select(tabHref: "/queue?status=read")
		XCTAssertEqual(viewModel.articles.map(\.id), ["r1"], "precondition: the Read tab is shown while the To Read page is still in flight")
		await viewModel.loadMore()
		await stale.value

		assertReleasedByTheOtherResponse(started)
		XCTAssertEqual(StubURLProtocol.records.count, requestsBefore + 3, "the stale To Read page, the Read tab, and the Read tab's own next page were all requested")
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["r1", "r2"],
			"the Read tab's own next page loads: a page request the tab switch superseded neither blocks it nor lands under it"
		)
		XCTAssertFalse(viewModel.hasMore)
	}

	func testATabWhoseLoadFailedAfterADeepScrollStillReconcilesOnTheNextRead() async {
		let unreadNext = ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=unread&page=2\" }"
		var readTabDown = true
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query.contains("page=2"):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u3")], page: 2, tabsJSON: Fixtures.tabs(current: "unread")
				))
			case ("/queue", let query) where query.contains("status=read"):
				return readTabDown
					? .json(500, "{}")
					: .json(200, Fixtures.collection(entitiesJSON: [self.readArticle(id: "r1")], tabsJSON: Fixtures.tabs(current: "read")))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u1"), Fixtures.article(id: "u2")],
					extraLinks: unreadNext, total: 3, tabsJSON: Fixtures.tabs(current: "unread")
				))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["u1", "u2", "u3"], "precondition: two pages of To Read are loaded")

		await viewModel.select(tabHref: "/queue?status=read")
		XCTAssertNotNil(viewModel.errorText, "precondition: the Read tab's load failed")
		XCTAssertTrue(viewModel.articles.isEmpty)

		readTabDown = false
		await viewModel.handleForeground()

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["r1"],
			"an empty tab is a fresh single page, so the foreground re-read reconciles it instead of holding a scroll position it no longer has"
		)
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read")
	}

	func testSelectionIsKeptWhenAFollowedCollectionCarriesNoCurrentTab() async {
		let uncurrent = """
		{ "label": "To Read", "rel": "tab", "href": "/queue?status=unread" },
		{ "label": "Read", "rel": "tab", "href": "/queue?status=read" }
		"""
		let unfiltered = Fixtures.collection(entitiesJSON: [Fixtures.article(id: "any")], tabsJSON: uncurrent)
		let tabbed = tabbedReadlistHandler()
		StubURLProtocol.setHandler { request, body in
			switch request.url?.path {
			case "/queue/purge": return .redirect(to: "/queue?all")
			case "/queue" where request.url?.query == "all": return .json(200, unfiltered)
			default: return tabbed(request, body)
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.select(tabHref: "/queue?status=read")

		await viewModel.invoke(purgeAction)

		XCTAssertEqual(viewModel.articles.map(\.id), ["any"], "the followed collection is still adopted")
		XCTAssertEqual(viewModel.tabs.map(\.isCurrent), [false, false], "and its tabs are shown as the server sent them")
		XCTAssertEqual(
			viewModel.selectedTabHref, "/queue?status=read",
			"with no current tab in the response, the selection the user made is kept"
		)
	}

	private func workArticle(id: String) -> String {
		"""
		{ "class": ["article"], "rel": ["item"],
			"properties": { "id": "\(id)", "url": "https://example.com/\(id)", "status": "unread" },
			"links": [{ "rel": ["read"], "href": "/queue/\(id)/view?queue=work" }],
			"actions": [
				{ "name": "update-status", "title": "Mark as read", "href": "/queue/\(id)/status?queue=work", "method": "POST", "type": "application/x-www-form-urlencoded", "fields": [{ "name": "status", "type": "text", "value": "read" }] }
			] }
		"""
	}

	private func ownReadlists(current href: String) -> String {
		func rel(_ entry: String) -> String { entry == href ? "current" : "readlist" }
		return """
		{ "label": "All", "rel": "\(rel("/queue"))", "href": "/queue" },
		{ "label": "Work", "rel": "\(rel("/queue?queue=work"))", "href": "/queue?queue=work" },
		{ "label": "Home", "rel": "\(rel("/queue?queue=home"))", "href": "/queue?queue=home" }
		"""
	}

	private func threeReadlistHandler() -> (URLRequest, Data) -> StubURLProtocol.Stub {
		return { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				let queue = request.url
					.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?
					.queryItems?.first { $0.name == "queue" }?.value
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1")],
					tabsJSON: Fixtures.tabs(current: "unread", queue: queue),
					readlistsJSON: self.ownReadlists(current: queue.map { "/queue?queue=\($0)" } ?? "/queue")
				))
			default:
				return .json(404, "{}")
			}
		}
	}

	private func addressesWork(_ request: URLRequest) -> Bool {
		(request.url?.query ?? "").contains("queue=work")
	}

	private func requestedHrefs() -> [String] {
		StubURLProtocol.records.compactMap { record -> String? in
			guard let url = record.request.url else { return nil }
			return url.query.map { "\(url.path)?\($0)" } ?? url.path
		}
	}

	private func readlistedHandler(
		workAfterStatusPost: [String]? = nil,
		workTabsJSON: String = Fixtures.tabs(current: "unread", queue: "work")
	) -> (URLRequest, Data) -> StubURLProtocol.Stub {
		var statusPosted = false
		return { request, _ in
			let url = request.url
			if url?.path.hasSuffix("/status") == true {
				statusPosted = true
				return .redirect(to: self.addressesWork(request) ? "/queue?queue=work" : "/queue")
			}
			switch (url?.path, self.addressesWork(request)) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", true):
				let entities = statusPosted ? (workAfterStatusPost ?? [self.workArticle(id: "w1")]) : [self.workArticle(id: "w1")]
				return .json(200, Fixtures.collection(
					entitiesJSON: entities, total: entities.count,
					tabsJSON: workTabsJSON, readlistsJSON: Fixtures.readlists(current: "/queue?queue=work")
				))
			case ("/queue", false):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")], total: 2,
					tabsJSON: Fixtures.tabs(current: "unread"), readlistsJSON: Fixtures.readlists(current: "/queue")
				))
			default:
				return .json(404, "{}")
			}
		}
	}

	private func holdingWork(
		_ handler: @escaping (URLRequest, Data) -> StubURLProtocol.Stub,
		on gate: DispatchSemaphore
	) -> (URLRequest, Data) -> StubURLProtocol.Stub {
		return { request, body in
			let stub = handler(request, body)
			return self.addressesWork(request) ? stub.held(until: gate) : stub
		}
	}

	func testRefreshExposesTheServersReadlistsAndSelectsTheCurrentOne() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		XCTAssertEqual(viewModel.readlists, [], "no readlists before a collection has loaded")
		XCTAssertNil(viewModel.selectedReadlistHref)

		await viewModel.refresh()

		XCTAssertEqual(
			viewModel.readlists.map(\.label), ["All", "Work"],
			"the readlist set and its labels are the server's, verbatim"
		)
		XCTAssertEqual(
			viewModel.selectedReadlistHref, "/queue",
			"the entry point's collection decides which readlist is shown"
		)
		XCTAssertEqual(
			viewModel.readlistMenu.map(\.isSelected), [true, false],
			"so the menu checkmarks the readlist the list is showing"
		)
		XCTAssertTrue(viewModel.offersReadlistSwitching, "two readlists earn the switcher")
	}

	func testSelectReadlistFollowsItsHrefAndReplacesTheListAndItsTabs() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"], "precondition: All is shown")

		await viewModel.select(readlistHref: "/queue?queue=work")

		let switched = StubURLProtocol.records.last?.request.url
		XCTAssertEqual(switched?.path, "/queue")
		XCTAssertEqual(
			switched?.query, "queue=work",
			"the readlist's server-built href is followed as-is; the client builds no queue query"
		)
		XCTAssertEqual(viewModel.articles.map(\.id), ["w1"], "the readlist's collection replaces the list")
		XCTAssertEqual(viewModel.selectedReadlistHref, "/queue?queue=work")
		XCTAssertEqual(
			viewModel.selectedTabHref, "/queue?queue=work&status=unread",
			"and the tab strip that comes back is the readlist's own"
		)

		await viewModel.select(tabHref: "/queue?queue=work&status=read")

		XCTAssertEqual(
			StubURLProtocol.records.last?.request.url?.query, "queue=work&status=read",
			"a tab tapped inside the readlist stays inside it"
		)
	}

	func testSelectingTheReadlistAlreadyShownIsANoOp() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let requestsAfterLoad = StubURLProtocol.records.count

		await viewModel.select(readlistHref: "/queue")

		XCTAssertEqual(
			StubURLProtocol.records.count, requestsAfterLoad,
			"re-selecting the readlist already shown issues no request"
		)
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"], "and leaves the list in place")
	}

	func testTheReadlistSelectionFollowsTheTapBeforeItsCollectionLands() async {
		let gate = DispatchSemaphore(value: 0)
		StubURLProtocol.setHandler(holdingWork(readlistedHandler(), on: gate))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let requestsBefore = StubURLProtocol.records.count

		let switching = Task { await viewModel.select(readlistHref: "/queue?queue=work") }
		await awaitRecordedRequests(requestsBefore + 1)

		XCTAssertEqual(
			viewModel.selectedReadlistHref, "/queue?queue=work",
			"the menu follows the tap immediately, so the user is never shown a selection they did not make"
		)
		await viewModel.select(readlistHref: "/queue?queue=work")
		XCTAssertEqual(
			StubURLProtocol.records.count, requestsBefore + 1,
			"a second tap on the readlist already being loaded issues no second request"
		)

		gate.signal()
		await switching.value

		XCTAssertEqual(viewModel.articles.map(\.id), ["w1"], "the held collection lands under the selection it was asked for")
	}

	func testSelectingAnotherReadlistWhileASwitchIsStillInFlightFollowsTheLatestChoice() async {
		let gate = DispatchSemaphore(value: 0)
		StubURLProtocol.setHandler(holdingWork(readlistedHandler(), on: gate))
		let defaults = TestSupport.ephemeralDefaults()
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)
		await viewModel.refresh()
		let requestsBefore = StubURLProtocol.records.count

		let switching = Task { await viewModel.select(readlistHref: "/queue?queue=work") }
		await awaitRecordedRequests(requestsBefore + 1)
		await viewModel.select(readlistHref: "/queue")
		gate.signal()
		await switching.value

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2"],
			"the readlist chosen last owns the list; the Work collection lands too late to replace it"
		)
		XCTAssertEqual(viewModel.selectedReadlistHref, "/queue", "and the menu is left on the change of mind, not the abandoned tap")
		XCTAssertEqual(
			LastViewedReadlist(defaults: defaults).href, "/queue",
			"the launch preference follows the readlist actually shown"
		)
	}

	func testTheTabStripIsWithdrawnDuringAReadlistSwitch() async {
		let gate = DispatchSemaphore(value: 0)
		StubURLProtocol.setHandler(holdingWork(readlistedHandler(), on: gate))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.tabs.map(\.label), ["To Read", "Read"], "precondition: All's tab strip is shown")
		let requestsBefore = StubURLProtocol.records.count

		let switching = Task { await viewModel.select(readlistHref: "/queue?queue=work") }
		await awaitRecordedRequests(requestsBefore + 1)

		XCTAssertEqual(
			viewModel.tabs, [],
			"the readlist being left takes its tab strip with it, so no tab tap can land under the readlist arriving"
		)
		XCTAssertNil(viewModel.selectedTabHref, "and nothing is left selected in it")

		gate.signal()
		await switching.value

		XCTAssertEqual(
			viewModel.tabs.map(\.href),
			["/queue?queue=work&status=unread", "/queue?queue=work&status=read"],
			"the strip returns as the arriving readlist's own"
		)
		XCTAssertEqual(
			Array(requestedHrefs().dropFirst(requestsBefore)), ["/queue?queue=work"],
			"every request the switch issued addresses the readlist being opened"
		)
	}

	func testAReadlistWhoseLoadFailedKeepsTheMenuOnItAndCanBeLeftAgain() async {
		let readlisted = readlistedHandler()
		StubURLProtocol.setHandler { request, body in
			self.addressesWork(request) ? .json(500, "{}") : readlisted(request, body)
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertEqual(viewModel.errorText, "Server error 500.", "the failed readlist reports its own failure")
		XCTAssertEqual(
			viewModel.selectedReadlistHref, "/queue?queue=work",
			"the menu stays on the readlist the user asked for, so the failure is attributable to it"
		)
		let requestsBefore = StubURLProtocol.records.count

		await viewModel.select(readlistHref: "/queue")

		XCTAssertEqual(
			StubURLProtocol.records.count, requestsBefore + 1,
			"a readlist whose load failed can still be left — the selection guard reads the tap, not the load"
		)
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"])
		XCTAssertEqual(viewModel.errorText, nil, "and the collection that lands clears the banner")
	}

	func testInvokeUpdateStatusOnAReadlistStaysOnIt() async throws {
		StubURLProtocol.setHandler(readlistedHandler(workAfterStatusPost: [workArticle(id: "w2")]))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.select(readlistHref: "/queue?queue=work")
		XCTAssertEqual(viewModel.articles.map(\.id), ["w1"], "precondition: the Work readlist is shown")

		let target = viewModel.articles[0]
		await viewModel.invoke(try updateStatusAction(of: target))

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["w2"],
			"the collection the mutation redirected to is adopted — the readlist's, not the entry point's"
		)
		XCTAssertEqual(
			viewModel.selectedReadlistHref, "/queue?queue=work",
			"the selection follows the adopted collection's current readlist, so the app stays on Work"
		)
		XCTAssertEqual(StubURLProtocol.records.last?.request.url?.query, "queue=work")
		XCTAssertEqual(viewModel.errorText, nil)
	}

	private func reReadAfterSelectingTheWorkReadlist(
		_ reconcile: (ReadingListViewModel) async -> Void
	) async -> (path: String?, query: String?) {
		StubURLProtocol.setHandler(readlistedHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.select(readlistHref: "/queue?queue=work")
		let requestsBefore = StubURLProtocol.records.count

		await reconcile(viewModel)

		XCTAssertEqual(StubURLProtocol.records.count, requestsBefore + 1, "the reconciliation is exactly one re-read")
		XCTAssertEqual(viewModel.selectedReadlistHref, "/queue?queue=work", "the readlist survives the re-read")
		let url = StubURLProtocol.records.last?.request.url
		return (url?.path, url?.query)
	}

	func testReaderStatusChangedReReadsTheSelectedReadlist() async {
		let reRead = await reReadAfterSelectingTheWorkReadlist { await $0.readerStatusChanged() }
		XCTAssertEqual(reRead.path, "/queue")
		XCTAssertEqual(
			reRead.query, "queue=work&status=unread",
			"the reader's status change re-reads inside the selected readlist, not the entry point"
		)
	}

	func testHandleForegroundReReadsTheSelectedReadlist() async {
		let reRead = await reReadAfterSelectingTheWorkReadlist { await $0.handleForeground() }
		XCTAssertEqual(reRead.path, "/queue")
		XCTAssertEqual(
			reRead.query, "queue=work&status=unread",
			"the foreground converge re-reads inside the selected readlist, not the entry point"
		)
	}

	func testWebSheetDismissalReReadsTheSelectedReadlist() async {
		let reRead = await reReadAfterSelectingTheWorkReadlist { await $0.handleWebSheetDismissal() }
		XCTAssertEqual(reRead.path, "/queue")
		XCTAssertEqual(
			reRead.query, "queue=work&status=unread",
			"the dismissal probe re-reads inside the selected readlist, not the entry point"
		)
	}

	func testTheViewedReadlistIsRememberedOnceItsCollectionLands() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let defaults = TestSupport.ephemeralDefaults()
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)
		XCTAssertNil(LastViewedReadlist(defaults: defaults).href, "nothing is remembered before a collection lands")

		await viewModel.refresh()

		XCTAssertEqual(
			LastViewedReadlist(defaults: defaults).href, "/queue",
			"the collection names its own readlist, so even the entry point's is remembered"
		)

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertEqual(
			LastViewedReadlist(defaults: defaults).href, "/queue?queue=work",
			"the readlist the user switched to is what the next launch opens on"
		)

		await viewModel.select(readlistHref: "/queue")

		XCTAssertEqual(LastViewedReadlist(defaults: defaults).href, "/queue", "switching back moves the preference back")
	}

	func testConfirmsHandPickedAsHomeFromTheReadlistsItBrowses() async {
		let handPicked = "/queue?scope=hand-picked"
		var designated = "/queue?queue=work"
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/choose-home" {
				designated = handPicked
				return .redirect(to: handPicked)
			}
			let picked = request.url?.query == "scope=hand-picked"
			let chooseHome = picked && designated != handPicked
				? #"{"name":"set-home-readlist","title":"Set Hand Picked as home","method":"POST","href":"/choose-home"}"#
				: ""
			return .json(200, """
			{"class":["collection","articles"],"entities":[],"links":[{"rel":["home"],"href":"\(designated)"}],
			"properties":{"readlists":[{"rel":"readlist","label":"All","href":"/queue"},{"rel":"readlist","label":"Work","href":"/queue?queue=work"}],
			"browseReadlists":[{"rel":"\(picked ? "current" : "readlist")","label":"Hand Picked","href":"\(handPicked)"},
			{"rel":"readlist","label":"All","href":"/queue"},{"rel":"readlist","label":"Work","href":"/queue?queue=work"}]},
			"actions":[\(chooseHome)]}
			""")
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: TestSupport.ephemeralDefaults())
		await viewModel.loadIfNeeded()
		await viewModel.select(readlistHref: handPicked)
		guard let action = viewModel.setHomeAction else { return XCTFail("Hand Picked offers set-home while Work is Home") }
		await viewModel.invoke(action)
		XCTAssertEqual(viewModel.homeStatus, "Hand Picked is now your home readlist.")
		XCTAssertNil(viewModel.setHomeAction)
	}

	func testNeutralLaunchFollowsAdvertisedHomeWhenAllWasRemembered() async {
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue")
		StubURLProtocol.setHandler { request, _ in
			let picked = request.url?.query == "scope=hand-picked"
			return .json(200, """
			{"class":["collection","articles"],"entities":[],"links":[{"rel":["home"],"href":"/queue?scope=hand-picked"}],
			"properties":{"readlists":[{"rel":"current","label":"All","href":"/queue"}],
			"browseReadlists":[{"rel":"\(picked ? "current" : "readlist")","label":"Hand Picked","href":"/queue?scope=hand-picked","description":"All your manual saves are added here"},
			{"rel":"\(picked ? "readlist" : "current")","label":"All","href":"/queue"}]}}
			""")
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)
		await viewModel.loadIfNeeded()
		await viewModel.loadIfNeeded()
		XCTAssertEqual(requestedHrefs(), ["/", "/queue?scope=hand-picked"])
		XCTAssertEqual(viewModel.currentReadlistLabel, "Hand Picked")
		XCTAssertEqual(viewModel.currentReadlistDescription, "All your manual saves are added here")
		XCTAssertNil(viewModel.sharedArticlesDrop)
	}

	func testLaunchDiscoversHomeBeforeUsingAnOlderServersRememberedReadlist() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?queue=work")
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)

		await viewModel.loadIfNeeded()

		XCTAssertEqual(
			requestedHrefs(), ["/", "/queue", "/queue?queue=work"],
			"an older server without Home uses the remembered readlist"
		)
		XCTAssertEqual(viewModel.articles.map(\.id), ["w1"])
		XCTAssertEqual(viewModel.selectedReadlistHref, "/queue?queue=work")
	}

	func testColdLaunchFollowsHomeAndRefreshStaysOnTheSelectedList() async {
		let home = "/queue?queue=work"
		let homeLink = #", {"rel":["home"],"href":"/queue?queue=work"}"#
		StubURLProtocol.setHandler { request, _ in
			if request.url?.query?.contains("queue=work") == true {
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "home")], extraLinks: homeLink,
					tabsJSON: Fixtures.tabs(current: "unread", queue: "work"),
					readlistsJSON: Fixtures.readlists(current: home)
				))
			}
			return .json(200, Fixtures.collection(
				entitiesJSON: [], extraLinks: homeLink, tabsJSON: Fixtures.tabs(current: "unread"),
				readlistsJSON: Fixtures.readlists(current: "/queue")
			))
		}
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue")
		let model = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)
		await model.loadIfNeeded()
		XCTAssertEqual(model.articles.map(\.id), ["home"])
		XCTAssertEqual(model.readlistMenu.first(where: \.isHome)?.href, home)
		XCTAssertEqual(model.readlistMenu.map(\.displayedLabel), ["All", "Work · Home"])
		await model.select(readlistHref: "/queue")
		await model.refresh()
		XCTAssertEqual(model.selectedReadlistHref, "/queue")
		XCTAssertEqual(model.readlistMenu.first(where: \.isHome)?.href, home)
	}

	private func assertLaunchFallsBackToTheEntryPoint(
		whenTheRememberedReadlistAnswers failure: @escaping () throws -> StubURLProtocol.Stub,
		file: StaticString = #filePath,
		line: UInt = #line
	) async {
		StubURLProtocol.reset()
		let readlisted = readlistedHandler()
		StubURLProtocol.setHandler { request, body in
			self.addressesWork(request) ? try failure() : readlisted(request, body)
		}
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?queue=work")
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)

		await viewModel.loadIfNeeded()

		XCTAssertEqual(
			requestedHrefs(), ["/", "/queue", "/queue?queue=work"],
			"the failed readlist falls back to the entry collection already discovered",
			file: file, line: line
		)
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2"],
			"so the reader is shown a list rather than an empty screen",
			file: file, line: line
		)
		XCTAssertEqual(viewModel.errorText, nil, "the recovered launch shows no banner", file: file, line: line)
		XCTAssertEqual(
			LastViewedReadlist(defaults: defaults).href, "/queue",
			"the failure forgets nothing — the collection that landed is what re-remembers itself",
			file: file, line: line
		)
	}

	func testLaunchShowsTheEntryPointListWhenTheRememberedReadlistFails() async {
		await assertLaunchFallsBackToTheEntryPoint(whenTheRememberedReadlistAnswers: { .json(500, "{}") })
		await assertLaunchFallsBackToTheEntryPoint(whenTheRememberedReadlistAnswers: {
			throw URLError(.notConnectedToInternet)
		})
	}

	func testLaunchKeepsTheRememberedReadlistWhenTheEntryPointFallbackFailsToo() async {
		StubURLProtocol.setHandler { _, _ in .json(500, "{}") }
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?queue=work")
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.errorText, "Server error 500.", "the fallback's own failure is what the reader sees")
		XCTAssertEqual(
			LastViewedReadlist(defaults: defaults).href, "/queue?queue=work",
			"a dead radio or a 5xx is not a stale readlist, so the next launch still opens on it"
		)
	}

	func testLaunchFunnelsAnAuthFailureOnTheRememberedReadlistIntoSignOut() async {
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/oauth/token" ? .json(400, "{\"error\":\"invalid_grant\"}") : .json(401, "{}")
		}
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?queue=work")
		var expired = 0
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(), defaults: defaults, onSessionExpired: { expired += 1 }
		)

		await viewModel.loadIfNeeded()

		XCTAssertEqual(expired, 1, "an expired session signs the reader out instead of retrying at the entry point")
		XCTAssertEqual(
			requestedHrefs(), ["/", "/oauth/token"],
			"the single token refresh is the only other call under a dead session"
		)
		XCTAssertEqual(viewModel.errorText, nil, "a session-expiry logout is not shown as an error banner")
	}

	func testLaunchStaysPointedAtTheRememberedReadlistWhenItsCollectionCarriesNoCurrentTab() async {
		let uncurrent = """
		{ "label": "To Read", "rel": "tab", "href": "/queue?queue=work&status=unread" },
		{ "label": "Read", "rel": "tab", "href": "/queue?queue=work&status=read" }
		"""
		StubURLProtocol.setHandler(readlistedHandler(workTabsJSON: uncurrent))
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?queue=work")
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)
		await viewModel.loadIfNeeded()
		XCTAssertEqual(viewModel.tabs.map(\.isCurrent), [false, false], "precondition: the collection names no current tab")

		await viewModel.handleForeground()

		XCTAssertEqual(
			requestedHrefs(), ["/", "/queue", "/queue?queue=work", "/queue?queue=work"],
			"the remembered href is what the list re-reads, so a tab-less collection still converges inside its readlist"
		)
	}

	func testAChoiceAnotherProcessRecordsIsWhatTheListReportsWithNothingToRefreshIt() {
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		ShareTarget(container: shareContainer).record(hrefs: ["/queue"])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: shareContainer)
		XCTAssertEqual(viewModel.shareTargetHrefs, ["/queue"], "the recorded choice is read as the app comes up")

		ShareTarget(container: shareContainer).record(hrefs: ["/queue?queue=work", "/queue?queue=home"])

		XCTAssertEqual(
			viewModel.shareTargetHrefs, ["/queue?queue=work", "/queue?queue=home"],
			"the share sheet records from another process while the app keeps running; a copy refreshed on launch or foreground would still show the first answer"
		)
	}

	func testSharedChoicesRedrawAfterAToggleAndAfterReturningToTheApp() async {
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		let target = ShareTarget(container: shareContainer)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: shareContainer)
		let work = Readlist(entry: CollectionReadlist(label: "Work", rel: "readlist", href: "/queue?queue=work"))
		var redraws = 0
		let observation = viewModel.objectWillChange.sink { redraws += 1 }
		defer { observation.cancel() }

		viewModel.toggleSharedArticlesDrop(into: work)

		XCTAssertEqual(redraws, 1, "ticking a readlist must redraw its checkbox even though the choice lives on disk")
		XCTAssertEqual(viewModel.shareTargetHrefs, [work.href])

		target.record(hrefs: ["/queue?queue=home"])
		await viewModel.handleForeground()

		XCTAssertEqual(redraws, 2, "returning from the share sheet must redraw its answer even when no list reload runs")
		XCTAssertEqual(viewModel.shareTargetHrefs, ["/queue?queue=home"])
		XCTAssertEqual(StubURLProtocol.records.count, 0, "refreshing a local choice needs no server round trip")
	}

	func testABuildWithNoAppGroupOffersNoDropRow() async {
		StubURLProtocol.setHandler(threeReadlistHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: nil)

		await viewModel.refresh()
		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertNil(
			viewModel.sharedArticlesDrop,
			"with nowhere both processes can read, a tick the share sheet could never see must not be offered"
		)
		XCTAssertEqual(
			viewModel.readlistMenu.map(\.isShareTarget), [true, false, false],
			"and only the mainline, where every save lands, is badged as where shared articles drop"
		)
	}

	func testEveryReadlistStartsUntickedUntilTheReaderTicksOne() async {
		StubURLProtocol.setHandler(threeReadlistHandler())
		let defaults = TestSupport.ephemeralDefaults()
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)

		await viewModel.refresh()

		XCTAssertEqual(viewModel.shareTargetHrefs, [], "nothing has been ticked, so no readlist claims shared articles")
		XCTAssertEqual(
			viewModel.readlistMenu.map(\.isShareTarget), [true, false, false],
			"and no readlist of the reader's own is badged as one shared articles drop into"
		)

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertEqual(viewModel.sharedArticlesDrop?.showsTick, false, "switching readlists ticks nothing either")
	}

	func testTickingSeveralReadlistsDropsSharedArticlesIntoEachOfThem() async throws {
		StubURLProtocol.setHandler(threeReadlistHandler())
		let defaults = TestSupport.ephemeralDefaults()
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, shareContainer: shareContainer)
		await viewModel.refresh()
		await viewModel.select(readlistHref: "/queue?queue=work")
		try tickTheBoxOnScreen(viewModel)

		await viewModel.select(readlistHref: "/queue?queue=home")
		try tickTheBoxOnScreen(viewModel)

		XCTAssertEqual(viewModel.sharedArticlesDrop?.showsTick, true, "the box on the readlist on screen is ticked")
		XCTAssertEqual(
			ShareTarget(container: shareContainer).hrefs, ["/queue?queue=work", "/queue?queue=home"],
			"the extension is a separate process, so every tick is written to the shared suite"
		)
		XCTAssertEqual(
			viewModel.readlistMenu.map(\.badgeSystemImage),
			["square.and.arrow.up", "square.and.arrow.up", "square.and.arrow.up"],
			"and the menu badges every readlist shared articles drop into"
		)

		await viewModel.select(readlistHref: "/queue")

		XCTAssertEqual(
			viewModel.sharedArticlesDrop, .always(label: "All"),
			"All is on screen while shares drop into Work and Home, and it says shares land here too"
		)
	}

	func testUntickingOneReadlistLeavesTheOthersTicked() async throws {
		StubURLProtocol.setHandler(threeReadlistHandler())
		let defaults = TestSupport.ephemeralDefaults()
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, shareContainer: shareContainer)
		await viewModel.refresh()
		await viewModel.select(readlistHref: "/queue?queue=work")
		try tickTheBoxOnScreen(viewModel)
		await viewModel.select(readlistHref: "/queue?queue=home")
		try tickTheBoxOnScreen(viewModel)

		await viewModel.select(readlistHref: "/queue?queue=work")
		try tickTheBoxOnScreen(viewModel)

		XCTAssertEqual(viewModel.sharedArticlesDrop?.showsTick, false, "the box on screen is unticked again")
		XCTAssertEqual(
			ShareTarget(container: shareContainer).hrefs, ["/queue?queue=home"],
			"unticking one box says nothing about the readlists still ticked"
		)
		XCTAssertEqual(
			viewModel.readlistMenu.map(\.isShareTarget), [true, false, true],
			"so the menu badges what is left"
		)
	}

	func testUntickingTheLastReadlistStopsSharedArticlesDroppingIntoAnyOfThem() async throws {
		StubURLProtocol.setHandler(threeReadlistHandler())
		let defaults = TestSupport.ephemeralDefaults()
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, shareContainer: shareContainer)
		await viewModel.refresh()
		await viewModel.select(readlistHref: "/queue?queue=work")
		try tickTheBoxOnScreen(viewModel)

		try tickTheBoxOnScreen(viewModel)

		XCTAssertEqual(
			ShareTarget(container: shareContainer).hrefs, [],
			"no readlist claims shared articles, so the server files them where it files an unaddressed save"
		)
		XCTAssertTrue(
			ShareTarget(container: shareContainer).isDecided,
			"the reader has answered the question, so the share sheet must not ask it again"
		)
	}

	func testTheMainlineReadlistShowsALockedTickInsteadOfNoBoxAtAll() async {
		StubURLProtocol.setHandler(threeReadlistHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(
			viewModel.selectedReadlistHref, "/queue",
			"precondition: the entry point answers with the collection its own root link names"
		)
		XCTAssertEqual(
			viewModel.sharedArticlesDrop, .always(label: "All"),
			"every save is in the whole queue already, so the box states that rule rather than leaving it unsaid"
		)
		XCTAssertNil(
			viewModel.sharedArticlesDrop?.choice,
			"and it names no readlist, so a tap has nothing to record and the tick cannot be taken away"
		)

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertEqual(
			viewModel.sharedArticlesDrop?.choice?.label, "Work",
			"a readlist of the reader's own is somewhere a shared article can be sent, so it is theirs to tick"
		)
	}

	func testShowingTheLockedMainlineRowDecidesNothingOnTheReadersBehalf() async {
		StubURLProtocol.setHandler(threeReadlistHandler())
		let defaults = TestSupport.ephemeralDefaults()
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, shareContainer: shareContainer)

		await viewModel.refresh()

		XCTAssertEqual(
			viewModel.sharedArticlesDrop?.showsTick, true,
			"precondition: the mainline readlist is on screen showing its locked tick"
		)
		XCTAssertEqual(
			ShareTarget(container: shareContainer).hrefs, [],
			"a tick that states a server rule is not a readlist the extension should name on a save"
		)
		XCTAssertFalse(
			ShareTarget(container: shareContainer).isDecided,
			"and the reader has still not been asked, so the next share asks them"
		)
	}

	func testTheBoxReadsUntickedWhenATickedReadlistIsNoLongerAdvertised() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let defaults = TestSupport.ephemeralDefaults()
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		ShareTarget(container: shareContainer).record(hrefs: ["/queue?queue=deleted"])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, shareContainer: shareContainer)

		await viewModel.refresh()

		XCTAssertEqual(
			viewModel.readlistMenu.map(\.isShareTarget), [true, false],
			"a readlist the server no longer advertises badges nothing"
		)

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertEqual(
			viewModel.sharedArticlesDrop?.showsTick, false,
			"and the box on the readlist the reader does own reads unticked"
		)
	}

	private func canonicalReadlists(current href: String) -> String {
		func rel(_ entry: String) -> String { entry == href ? "current" : "readlist" }
		return """
		{ "label": "All", "rel": "\(rel("/queue"))", "href": "/queue" },
		{ "label": "Work", "rel": "\(rel("/queue?readlist=work"))", "href": "/queue?readlist=work" }
		"""
	}

	private func canonicalReadlistHandler() -> (URLRequest, Data) -> StubURLProtocol.Stub {
		return { request, _ in
			switch (request.url?.path, request.url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", "queue=work"):
				return .redirect(to: "/queue?readlist=work")
			case ("/queue", "queue=gone"):
				return .redirect(to: "/queue")
			case ("/queue", "readlist=work"):
				return .json(200, Fixtures.collection(
					entitiesJSON: [self.workArticle(id: "w1")],
					readlistsJSON: self.canonicalReadlists(current: "/queue?readlist=work")
				))
			case ("/queue", ""):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1")],
					readlistsJSON: self.canonicalReadlists(current: "/queue")
				))
			default:
				return .json(500, "{}")
			}
		}
	}

	func testATickedHrefTheServerRedirectsIsRewrittenToTheHrefItNowAdvertises() async {
		StubURLProtocol.setHandler(canonicalReadlistHandler())
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		ShareTarget(container: shareContainer).record(hrefs: ["/queue?queue=work"])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: shareContainer)

		await viewModel.refresh()
		await viewModel.shareTargetReconciliation?.value

		XCTAssertEqual(
			requestedHrefs(), ["/", "/queue", "/queue?queue=work", "/queue?readlist=work"],
			"a ticked href the collection does not advertise is followed once, through the redirect the server answers"
		)
		XCTAssertEqual(
			ShareTarget(container: shareContainer).hrefs, ["/queue?readlist=work"],
			"the href the redirect landed on is the one the collection advertises, so the tick is kept in that form"
		)
		XCTAssertEqual(viewModel.readlistMenu.map(\.isShareTarget), [true, true], "and the menu badges it again")

		StubURLProtocol.reset()
		StubURLProtocol.setHandler(canonicalReadlistHandler())
		await viewModel.refresh()
		await viewModel.shareTargetReconciliation?.value

		XCTAssertEqual(requestedHrefs(), ["/", "/queue"], "once rewritten, the tick is never followed again")
	}

	func testATickedHrefTheServerAnswersWithTheMainlineIsDropped() async {
		StubURLProtocol.setHandler(canonicalReadlistHandler())
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		ShareTarget(container: shareContainer).record(hrefs: ["/queue?queue=gone", "/queue?readlist=work"])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: shareContainer)

		await viewModel.refresh()
		await viewModel.shareTargetReconciliation?.value

		XCTAssertEqual(
			ShareTarget(container: shareContainer).hrefs, ["/queue?readlist=work"],
			"a readlist the server no longer knows answers with the mainline, which every save reaches anyway, so its tick is dropped"
		)
	}

	func testNothingIsFollowedWhileEveryTickedHrefIsAdvertised() async {
		StubURLProtocol.setHandler(canonicalReadlistHandler())
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		ShareTarget(container: shareContainer).record(hrefs: ["/queue?readlist=work"])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: shareContainer)

		await viewModel.refresh()
		await viewModel.shareTargetReconciliation?.value

		XCTAssertEqual(requestedHrefs(), ["/", "/queue"], "an advertised tick needs no round trip")
		XCTAssertEqual(ShareTarget(container: shareContainer).hrefs, ["/queue?readlist=work"])
	}

	func testAnAbsoluteTickedHrefTheCollectionAdvertisesRelativelyIsNotFollowed() async {
		StubURLProtocol.setHandler(canonicalReadlistHandler())
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		let absolute = "\(AppConfig.serverBaseURL)/queue?readlist=work"
		ShareTarget(container: shareContainer).record(hrefs: [absolute])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: shareContainer)

		await viewModel.refresh()
		await viewModel.shareTargetReconciliation?.value

		XCTAssertEqual(requestedHrefs(), ["/", "/queue"], "an href that resolves to an advertised one needs no round trip")
		XCTAssertEqual(ShareTarget(container: shareContainer).hrefs, [absolute])
	}

	func testATickTheReaderClearsWhileItsFollowIsInFlightStaysCleared() async {
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		ShareTarget(container: shareContainer).record(hrefs: ["/queue?queue=work"])
		let canonical = canonicalReadlistHandler()
		StubURLProtocol.setHandler { request, body in
			if request.url?.query == "queue=work" {
				ShareTarget(container: shareContainer).remove(href: "/queue?queue=work")
			}
			return canonical(request, body)
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: shareContainer)

		await viewModel.refresh()
		await viewModel.shareTargetReconciliation?.value

		XCTAssertEqual(requestedHrefs(), ["/", "/queue", "/queue?queue=work", "/queue?readlist=work"])
		XCTAssertEqual(
			ShareTarget(container: shareContainer).hrefs, [],
			"the follow does not bring back a tick the reader cleared"
		)
	}

	func testATickedHrefWhoseFollowFailsIsKeptForTheNextLoad() async {
		StubURLProtocol.setHandler(canonicalReadlistHandler())
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		ShareTarget(container: shareContainer).record(hrefs: ["/queue?queue=broken"])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), shareContainer: shareContainer)

		await viewModel.refresh()
		await viewModel.shareTargetReconciliation?.value

		XCTAssertEqual(requestedHrefs(), ["/", "/queue", "/queue?queue=broken"])
		XCTAssertEqual(
			ShareTarget(container: shareContainer).hrefs, ["/queue?queue=broken"],
			"a follow the server did not answer says nothing about where the tick belongs"
		)
		XCTAssertNil(viewModel.errorText, "and it is no reason to fail the list the reader asked for")
	}

	func testReadlistSwitchingIsOfferedOnlyWhenMoreThanOneReadlistIsAdvertised() async {
		let onlyAll = """
		{ "label": "All", "rel": "current", "href": "/queue" }
		"""
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/"
				? .redirect(to: "/queue")
				: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], readlistsJSON: onlyAll))
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(viewModel.readlists.map(\.label), ["All"], "precondition: the reader owns one readlist")
		XCTAssertFalse(
			viewModel.offersReadlistSwitching,
			"a reader with one readlist is shown no switcher"
		)
		XCTAssertNil(
			viewModel.sharedArticlesDrop,
			"and no drop checkbox, because there is nowhere else shares could drop"
		)
	}

	func testTheSubtitleNamesTheReadlistOnScreen() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		XCTAssertNil(viewModel.currentReadlistLabel, "there is no readlist to name before a collection lands")

		await viewModel.refresh()

		XCTAssertEqual(viewModel.currentReadlistLabel, "All", "the server's label, verbatim")

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertEqual(viewModel.currentReadlistLabel, "Work", "and it follows the readlist the reader switched to")
	}

	func testTheSubtitleNamesWhicheverReadlistTheServerAnsweredWith() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?queue=deleted")
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)

		await viewModel.loadIfNeeded()

		XCTAssertEqual(
			viewModel.currentReadlistLabel, "All",
			"a readlist the reader no longer owns is answered by the mainline collection, and the subtitle names what landed rather than what was asked for"
		)
	}

	func testTheDropCheckboxIsOfferedOnTheTabAReadlistOpensOn() async {
		StubURLProtocol.setHandler(readlistedHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		XCTAssertNil(
			viewModel.sharedArticlesDrop,
			"before a collection lands there is no tab to judge the checkbox against"
		)
		await viewModel.refresh()

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertEqual(
			viewModel.selectedTabHref, viewModel.tabs.first?.href,
			"precondition: a readlist opens on the tab its own href resolves to"
		)
		XCTAssertEqual(
			viewModel.sharedArticlesDrop?.choice?.label, "Work",
			"a shared article arrives unread, so the checkbox belongs on the tab it would arrive in"
		)
	}

	func testTheDropCheckboxIsHiddenOnEveryOtherTab() async {
		StubURLProtocol.setHandler(readlistedHandler(workTabsJSON: Fixtures.tabs(current: "read", queue: "work")))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		await viewModel.select(readlistHref: "/queue?queue=work")

		XCTAssertEqual(
			viewModel.tabs.map(\.isCurrent), [false, true],
			"precondition: the collection that landed lists a tab other than the one a readlist opens on"
		)
		XCTAssertNil(
			viewModel.sharedArticlesDrop,
			"a shared article never arrives already read, so the checkbox would be a promise this tab cannot keep"
		)
		XCTAssertTrue(
			viewModel.offersReadlistSwitching,
			"the readlist switcher stays, because switching readlists is not tab-bound"
		)
	}

	// MARK: - Mark as read

	/// A two-item readlist whose `/queue/{id}/status` POST behaves per `statusStub`.
	/// The first collection GET serves the two rows; when `laterReadlist` is given,
	/// every subsequent collection GET serves it instead — the post-action truth a
	/// followed redirect (or a convergence load) returns.
	private func markReadHandler(
		laterReadlist: String? = nil,
		statusStub: @escaping (String) -> StubURLProtocol.Stub
	) -> (URLRequest, Data) -> StubURLProtocol.Stub {
		var readlistGETs = 0
		return { request, _ in
			let path = request.url?.path ?? ""
			if path.hasSuffix("/status") { return statusStub(path) }
			switch path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				readlistGETs += 1
				if readlistGETs > 1, let laterReadlist { return .json(200, laterReadlist) }
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")],
					total: 2
				))
			default:
				return .json(404, "{}")
			}
		}
	}

	/// The `update-status` action the server advertised on a row, looked up by
	/// iterating its affordances — the same path the view does — so the test
	/// invokes the action the loop would render rather than a hand-built one.
	private func updateStatusAction(of article: Article) throws -> SirenAction {
		try XCTUnwrap(article.affordances.first { $0.token == "update-status" }?.action)
	}

	func testInvokeUpdateStatusAdoptsTheServersPostActionCollection() async throws {
		// The status POST redirects back to the collection; that followed body is
		// the post-action truth and replaces the list — the marked row is gone and
		// an item marked unread on the website (w1) appears without a refresh.
		let postAction = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a2"), Fixtures.article(id: "w1")], total: 2
		)
		StubURLProtocol.setHandler(markReadHandler(laterReadlist: postAction) { _ in .redirect(to: "/queue") })
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"])

		let target = viewModel.articles[0]
		await viewModel.invoke(try updateStatusAction(of: target))

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a2", "w1"],
			"the followed collection is adopted: the marked row is gone and a website-side unread item appears"
		)
		XCTAssertNil(viewModel.errorText)
	}

	func testInvokeOnADeepScrolledListAdoptsTheServersCollectionToTheDepthHeld() async throws {
		var acted = false
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			if url?.path.hasSuffix("/status") == true {
				acted = true
				return .redirect(to: "/queue")
			}
			switch (url?.path, url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query.contains("page=2"):
				return .json(200, Fixtures.collection(
					entitiesJSON: acted
						? [Fixtures.article(id: "a4"), Fixtures.article(id: "w1")]
						: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")],
					page: 2
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?page=2\" }"
				))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")

		let target = viewModel.articles[2]
		await viewModel.invoke(try updateStatusAction(of: target))

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2", "a4", "w1"],
			"the followed collection is adopted and re-followed to the depth held — so the viewport is not yanked to page 1 and no stale row is held over: the acted row is gone and a website-side change on page 2 (w1) appears"
		)
		XCTAssertEqual(
			StubURLProtocol.records(path: "/queue").filter { ($0.request.url?.query ?? "").contains("page=2") }.count, 2,
			"the second page is re-read through the fresh next link rather than kept from the stale stitched read"
		)
		XCTAssertNil(viewModel.errorText)
	}

	func testReaderStatusChangedOnADeepScrolledListAdoptsTheServersCollectionThroughFreshNextLinks() async {
		var marked = false
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", "page=2&stale"):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")], page: 2
				))
			case ("/queue", "page=2&fresh"):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a4"), Fixtures.article(id: "w1")], page: 2
				))
			case ("/queue", _):
				let next = marked ? "/queue?page=2&fresh" : "/queue?page=2&stale"
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"\(next)\" }"
				))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")

		marked = true
		await viewModel.readerStatusChanged()

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2", "a4", "w1"],
			"the row read inside the reader (a3) is gone at the depth it sat and a website-side change (w1) appears: the collection is re-read and adopted past page 1 — re-followed to the depth held so the viewport is not yanked to page 1, and never patched by an id the client holds"
		)
		XCTAssertEqual(
			Array(StubURLProtocol.records(path: "/queue").map { $0.request.url?.query ?? "" }.suffix(2)), ["", "page=2&fresh"],
			"the re-follow walks the fresh response's next link, not the href the stale stitched read held"
		)
		XCTAssertNil(viewModel.errorText)
	}

	func testAnAdoptionWhoseReFollowFailsMidWayKeepsThePagesItFetchedAndSurfacesTheError() async {
		var marked = false
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query.contains("page=3"):
				return marked
					? .json(500, Fixtures.sirenError(code: "boom", message: "nope"))
					: .json(200, Fixtures.collection(
						entitiesJSON: [Fixtures.article(id: "a5"), Fixtures.article(id: "a6")], page: 3
					))
			case ("/queue", let query) where query.contains("page=2"):
				return .json(200, Fixtures.collection(
					entitiesJSON: marked
						? [Fixtures.article(id: "a4")]
						: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?page=3\" }",
					page: 2
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?page=2\" }"
				))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.loadMore()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4", "a5", "a6"], "precondition: three pages are loaded")

		marked = true
		await viewModel.readerStatusChanged()

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2", "a4"],
			"the pages the re-follow did fetch are adopted as served; the page whose hop failed is not held over from the stale read"
		)
		XCTAssertEqual(viewModel.errorText, "nope", "the failed hop is surfaced like any other failed page load")
		XCTAssertTrue(viewModel.hasMore, "the page the hop could not fetch is still reachable by scrolling on")
	}

	/// Deep-scrolled on To Read, a mutation's re-follow hop is held until the user
	/// selects Read; the hop then answers with `hopAnswer`.
	private func adoptionReFollowInterruptedByATabChange(hopAnswer: StubURLProtocol.Stub) async throws -> ReadingListViewModel {
		let tabbed = tabbedReadlistHandler()
		let isReFollowHop: (URLRequest) -> Bool = { request in
			(request.url?.query ?? "").contains("page=2")
				&& StubURLProtocol.records.contains { $0.request.url?.path.hasSuffix("/status") == true }
		}
		StubURLProtocol.setHandler(holding({ request, body in
			let url = request.url
			let query = url?.query ?? ""
			if url?.path.hasSuffix("/status") == true { return .redirect(to: "/queue?status=unread") }
			if url?.path == "/queue", query.contains("page=2") {
				return isReFollowHop(request) ? hopAnswer : .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u3")], page: 2, tabsJSON: Fixtures.tabs(current: "unread")
				))
			}
			if url?.path == "/queue", query.isEmpty || query == "status=unread" {
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u1"), Fixtures.article(id: "u2")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=unread&page=2\" }",
					total: 3, tabsJSON: Fixtures.tabs(current: "unread")
				))
			}
			return tabbed(request, body)
		}, requestsWhere: isReFollowHop, untilOneWhere: isReadTabRequest))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["u1", "u2", "u3"], "precondition: two pages of To Read are loaded")
		let toggle = try updateStatusAction(of: viewModel.articles[0])

		let requestsBefore = StubURLProtocol.records.count
		let started = Date()
		let marked = Task { await viewModel.invoke(toggle) }
		await awaitRecordedRequests(requestsBefore + 3)
		await viewModel.select(tabHref: "/queue?status=read")
		await marked.value

		assertReleasedByTheOtherResponse(started)
		XCTAssertEqual(
			StubURLProtocol.records.count, requestsBefore + 4,
			"precondition: the mutation, its redirected re-list, the held re-follow hop and the Read tab's request all went out"
		)
		return viewModel
	}

	func testAnAdoptionReFollowInFlightWhenTheTabChangesNeverLandsUnderTheNewTab() async throws {
		let viewModel = try await adoptionReFollowInterruptedByATabChange(hopAnswer: .json(200, Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "u3")], page: 2, tabsJSON: Fixtures.tabs(current: "unread")
		)))

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["r1"],
			"the re-followed To Read pages belong to the tab the user left, so none of them lands under Read"
		)
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read")
	}

	func testAnAdoptionReFollowThatFailsAfterTheTabChangedLandsNothingUnderTheNewTab() async throws {
		let viewModel = try await adoptionReFollowInterruptedByATabChange(
			hopAnswer: .json(500, Fixtures.sirenError(code: "boom", message: "nope"))
		)

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["r1"],
			"a hop that fails after the user moved on lands neither the old tab's first page nor its error under Read"
		)
		XCTAssertNil(viewModel.errorText)
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read")
	}

	func testAReadInFlightWhenTheTabChangesLeavesTheLoadingStateToTheNewTabsLoad() async {
		let hopGate = DispatchSemaphore(value: 0)
		let readTabGate = DispatchSemaphore(value: 0)
		let tabbed = tabbedReadlistHandler()
		var page2Requests = 0
		StubURLProtocol.setHandler { request, body in
			let url = request.url
			let query = url?.query ?? ""
			if url?.path == "/queue", query.contains("page=2") {
				page2Requests += 1
				let page2 = StubURLProtocol.Stub.json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u3")], page: 2, tabsJSON: Fixtures.tabs(current: "unread")
				))
				return page2Requests == 2 ? page2.held(until: hopGate) : page2
			}
			if url?.path == "/queue", query.isEmpty || query == "status=unread" {
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u1"), Fixtures.article(id: "u2")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=unread&page=2\" }",
					total: 3, tabsJSON: Fixtures.tabs(current: "unread")
				))
			}
			if self.isReadTabRequest(request) { return tabbed(request, body).held(until: readTabGate) }
			return tabbed(request, body)
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["u1", "u2", "u3"], "precondition: two pages of To Read are loaded")

		let requestsBefore = StubURLProtocol.records.count
		let reload = Task { await viewModel.readerStatusChanged() }
		await awaitRecordedRequests(requestsBefore + 2)
		let selecting = Task { await viewModel.select(tabHref: "/queue?status=read") }
		await awaitRecordedRequests(requestsBefore + 3)
		hopGate.signal()
		await reload.value

		XCTAssertTrue(viewModel.isLoading, "the superseded re-read leaves the loading state to the Read tab's load, which is still in flight")
		XCTAssertEqual(viewModel.articles.map(\.id), [], "precondition: the Read tab's page has not landed")

		readTabGate.signal()
		await selecting.value

		XCTAssertFalse(viewModel.isLoading)
		XCTAssertEqual(viewModel.articles.map(\.id), ["r1"])
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read")
	}

	func testInvokeRefusedInAMediaTypeItCannotRenderSurfacesTheClientsOwnWordsAndLeavesTheRow() async throws {
		StubURLProtocol.setHandler(markReadHandler { _ in
			.json(403, Fixtures.messageRefusal([(type: "warning", mediaType: "text/markdown", body: "**locked**")]))
		})
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let target = viewModel.articles[0]
		await viewModel.invoke(try updateStatusAction(of: target))

		XCTAssertEqual(viewModel.messages, [], "a message the client can't render is dropped rather than shown")
		XCTAssertEqual(
			viewModel.errorText, "Couldn't complete that.",
			"but the refusal still reaches the user in the client's own words instead of vanishing"
		)
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"], "a refused mutation changes nothing")
	}

	func testAPageLoadInFlightWhenAMutationIsAdoptedIsDroppedRatherThanAppendedToTheFreshList() async throws {
		let gate = DispatchSemaphore(value: 0)
		var marked = false
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			if url?.path.hasSuffix("/status") == true {
				marked = true
				return .redirect(to: "/queue")
			}
			switch (url?.path, url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query.contains("page=3"):
				return StubURLProtocol.Stub.json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a5"), Fixtures.article(id: "a6")], page: 3
				)).held(until: gate)
			case ("/queue", let query) where query.contains("page=2"):
				return .json(200, Fixtures.collection(
					entitiesJSON: marked
						? [Fixtures.article(id: "a4"), Fixtures.article(id: "a5")]
						: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?page=3\" }",
					page: 2
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: marked
						? [Fixtures.article(id: "a2"), Fixtures.article(id: "a3")]
						: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?page=2\" }"
				))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")
		let toggle = try updateStatusAction(of: viewModel.articles[0])

		let requestsBefore = StubURLProtocol.records.count
		let more = Task { await viewModel.loadMore() }
		await awaitRecordedRequests(requestsBefore + 1)
		await viewModel.invoke(toggle)
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a2", "a3", "a4", "a5"],
			"precondition: the mutation's collection was adopted and re-followed to the depth held"
		)

		gate.signal()
		await more.value

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a2", "a3", "a4", "a5"],
			"the page requested from the pre-mutation cursor is dropped, not appended onto the fresh list"
		)
		XCTAssertTrue(viewModel.hasMore, "the fresh second page's next link stands, not the stale page's end of list")
	}

	func testAMutationAnsweredWithNoCollectionReReadsPastARefreshInFlightAndTheStaleRefreshIsDropped() async throws {
		let gate = DispatchSemaphore(value: 0)
		var queueGETs = 0
		var deleted = false
		StubURLProtocol.setHandler { request, _ in
			let path = request.url?.path ?? ""
			if path.hasSuffix("/delete") {
				deleted = true
				return StubURLProtocol.Stub(
					status: 200, headers: ["Content-Type": "text/html"], body: Data("<!doctype html>".utf8)
				)
			}
			switch path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				queueGETs += 1
				let collection = StubURLProtocol.Stub.json(200, Fixtures.collection(
					entitiesJSON: deleted
						? [Fixtures.article(id: "a2")]
						: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")],
					total: 2
				))
				return queueGETs == 2 ? collection.held(until: gate) : collection
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let target = viewModel.articles[0]
		let deleteAction = try XCTUnwrap(target.affordances.first { $0.token == "delete" }?.action)

		let requestsBefore = StubURLProtocol.records.count
		let pull = Task { await viewModel.refresh() }
		await awaitRecordedRequests(requestsBefore + 2)
		await viewModel.invoke(deleteAction)
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a2"],
			"precondition: the post-mutation re-read was issued and adopted despite the refresh in flight"
		)

		gate.signal()
		await pull.value

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a2"],
			"the pre-mutation refresh landing late is dropped rather than painting the deleted row back"
		)
		XCTAssertFalse(viewModel.isLoading)
	}

	func testHandleForegroundOnADeepScrolledListHoldsPositionWithoutReloading() async throws {
		// Returning to the foreground while deep-scrolled must not re-read the list —
		// that would collapse it to page 1 and lose the user's position. With no
		// share-sheet save recorded, the convergence no-ops (no extra GET), leaving
		// the paginated list intact.
		let nextLink = """
			,{ "rel": ["next"], "href": "/queue?page=2" }
			"""
		var page1GETs = 0
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query?.contains("page=2") == true:
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")], page: 2
				))
			case ("/queue", _):
				page1GETs += 1
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")], extraLinks: nextLink
				))
			default:
				return .json(404, "{}")
			}
		}
		let unseenSave = UnseenSave(containerURL: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), unseenSave: unseenSave)
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")

		await viewModel.handleForeground()

		XCTAssertEqual(page1GETs, 1, "a deep-scrolled foreground with no recorded save does not re-read the first page")
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"],
			"the paginated list is held in place — reconciliation waits for a pull-to-refresh or a recorded save"
		)
	}

	func testInvokeUpdateStatusOnADeepScrolledReadTabAdoptsTheReadTabToTheDepthHeld() async throws {
		let readNext = ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=read&page=2\" }"
		var toggled = false
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			if url?.path.hasSuffix("/status") == true {
				toggled = true
				return .redirect(to: Self.readTabLanding)
			}
			switch (url?.path, url?.query ?? "") {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query.contains("page=2"):
				return .json(200, Fixtures.collection(
					entitiesJSON: toggled
						? [self.readArticle(id: "r4"), self.readArticle(id: "w1")]
						: [self.readArticle(id: "r3"), self.readArticle(id: "r4")],
					page: 2, tabsJSON: Fixtures.tabs(current: "read")
				))
			case ("/queue", let query) where query.contains("status=read") || query.contains(Self.readTabLandingQuery):
				return .json(200, Fixtures.collection(
					entitiesJSON: [self.readArticle(id: "r1"), self.readArticle(id: "r2")],
					extraLinks: readNext, total: 4, tabsJSON: Fixtures.tabs(current: "read")
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "u1")], tabsJSON: Fixtures.tabs(current: "unread")
				))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.select(tabHref: "/queue?status=read")
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["r1", "r2", "r3", "r4"], "precondition: two pages of the Read tab are loaded")

		let target = viewModel.articles[2]
		let toggle = try updateStatusAction(of: target)
		XCTAssertEqual(toggle.fields?.first?.value, "unread", "precondition: a read item's toggle targets unread")
		await viewModel.invoke(toggle)

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["r1", "r2", "r4", "w1"],
			"a toggle to unread leaves the Read tab: the Read tab is re-followed to the depth held, no longer lists the acted row, and shows a change (w1) only the fresh second page carried"
		)
		XCTAssertEqual(
			StubURLProtocol.records(path: "/queue").filter { ($0.request.url?.query ?? "").contains("page=2") }.count, 2,
			"the second page is re-read through the fresh next link"
		)
		XCTAssertEqual(viewModel.selectedTabHref, "/queue?status=read", "the app stays on the tab it acted from")
		XCTAssertNil(viewModel.errorText)
	}

	func testInvokeSendsTheStatusFieldForUpdateStatus() async throws {
		StubURLProtocol.setHandler(markReadHandler { _ in .redirect(to: "/queue") })
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let target = viewModel.articles[0]
		await viewModel.invoke(try updateStatusAction(of: target))

		let record = try XCTUnwrap(StubURLProtocol.records(path: "/queue/a1/status").first)
		XCTAssertEqual(
			TestSupport.formFields(record.body)["status"], "read",
			"update-status carries the protocol-fixed status field, set to read"
		)
	}

	func testInvokeLeavesTheListInPlaceOnServerError() async throws {
		StubURLProtocol.setHandler(markReadHandler { _ in
			.json(500, Fixtures.sirenError(code: "boom", message: "nope"))
		})
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let target = viewModel.articles[0]
		await viewModel.invoke(try updateStatusAction(of: target))

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2"],
			"a failed invocation leaves the current list in place — nothing was dropped ahead of the server"
		)
		XCTAssertNotNil(viewModel.errorText)
	}

	func testInvokeDeleteAdoptsTheServersPostActionCollection() async throws {
		var readlistGETs = 0
		StubURLProtocol.setHandler { request, _ in
			let path = request.url?.path ?? ""
			if path.hasSuffix("/delete") { return .redirect(to: "/queue") }
			switch path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				readlistGETs += 1
				return readlistGETs == 1
					? .json(200, Fixtures.collection(
						entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")], total: 2
					))
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a2")]))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let target = viewModel.articles[0]
		let deleteAction = try XCTUnwrap(target.affordances.first { $0.token == "delete" }?.action)
		await viewModel.invoke(deleteAction)

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a2"],
			"the deleted item is gone from the adopted post-action collection"
		)
	}

	func testInvokeReReadsTheListWhenTheResponseIsNoCollection() async throws {
		var deleted = false
		StubURLProtocol.setHandler { request, _ in
			let path = request.url?.path ?? ""
			if path.hasSuffix("/delete") {
				deleted = true
				return StubURLProtocol.Stub(
					status: 200, headers: ["Content-Type": "text/html"], body: Data("<!doctype html>".utf8)
				)
			}
			switch path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(
					entitiesJSON: deleted
						? [Fixtures.article(id: "a2")]
						: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")],
					total: 2
				))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let target = viewModel.articles[0]
		let deleteAction = try XCTUnwrap(target.affordances.first { $0.token == "delete" }?.action)
		await viewModel.invoke(deleteAction)

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a2"],
			"with no collection in the response to adopt, the list is re-read and the server's post-action truth adopted"
		)
		XCTAssertEqual(
			StubURLProtocol.records(path: "/queue").count, 2,
			"the re-read is how the removal reaches the list — nothing is dropped by inference from the acted row's id"
		)
		XCTAssertNil(viewModel.errorText)
	}

	func testInvokeNonRemovingActionWithANonCollectionResponseReReadsTheList() async throws {
		let viewAction = """
			{ "name": "view-original", "title": "Open original", "href": "/queue/a1/original", "method": "GET" }
			"""
		let articleWithView = """
			{ "class": ["article"], "properties": { "id": "a1", "url": "https://example.com/x" },
				"actions": [\(viewAction)] }
			"""
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [articleWithView]))
			case "/queue/a1/original":
				return StubURLProtocol.Stub(
					status: 200,
					headers: ["Content-Type": "text/html"],
					body: Data("<!doctype html>".utf8)
				)
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"])

		let target = viewModel.articles[0]
		let action = try XCTUnwrap(target.affordances.first { $0.token == "view-original" }?.action)
		await viewModel.invoke(action)

		XCTAssertEqual(StubURLProtocol.records(path: "/queue").count, 2, "a response that is no collection is followed by a re-read")
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1"],
			"the re-read collection still lists the row, so the row is still there — by the server's word, not by the client's inference"
		)
		XCTAssertNil(viewModel.errorText)
	}

	func testReaderStatusChangedConvergesWithTheServerWithoutInferringDirection() async {
		// The reader's own POST already happened inside the webview, but the client
		// can't see which direction the toggle went, so it does not infer "read" and
		// drop a row — it re-reads the collection and adopts the server's truth, which
		// no longer lists the read item (a1) and brings in an item marked unread on
		// the website (w1).
		let postAction = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a2"), Fixtures.article(id: "w1")], total: 2
		)
		StubURLProtocol.setHandler(markReadHandler(laterReadlist: postAction) { _ in .redirect(to: "/queue") })
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		await viewModel.readerStatusChanged()

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a2", "w1"],
			"the server's re-read collection is adopted as truth; no row is dropped by inference"
		)
		XCTAssertTrue(
			StubURLProtocol.records.allSatisfy { $0.request.httpMethod != "POST" },
			"the reader already posted inside the webview; the app itself issues no POST — only the convergence GET"
		)
	}

	// MARK: - Foreground refresh

	func testHandleForegroundConvergesTheLoadedListWithTheServer() async {
		let postForeground = Fixtures.collection(
			entitiesJSON: [
				Fixtures.article(id: "a1"), Fixtures.article(id: "a2"), Fixtures.article(id: "w1"),
			],
			total: 3
		)
		StubURLProtocol.setHandler(markReadHandler(laterReadlist: postForeground) { _ in .redirect(to: "/queue") })
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"])

		await viewModel.handleForeground()

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2", "w1"],
			"returning to the foreground re-reads the list, so a website-side change appears without pull-to-refresh"
		)
	}

	func testHandleForegroundBeforeTheFirstLoadIsANoOp() async {
		StubURLProtocol.setHandler(markReadHandler { _ in .redirect(to: "/queue") })
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.handleForeground()

		XCTAssertTrue(
			StubURLProtocol.records.isEmpty,
			"at launch the initial load owns the fetch — the foreground hook does not race it with a second one"
		)
		XCTAssertTrue(viewModel.articles.isEmpty)
	}

	func testHandleForegroundOnADeepScrolledListReloadsWhenAShareSheetSaveIsPending() async throws {
		// A share-sheet save recorded while the app was away is the one change worth
		// the same first-page reset a pull-to-refresh performs: the deep-scrolled
		// hold gives way, the list converges to the server's new first page — where
		// the fresh link is — and the marker is consumed so the next return holds
		// position again.
		let nextLink = """
			,{ "rel": ["next"], "href": "/queue?page=2" }
			"""
		var saved = false
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query?.contains("page=2") == true:
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")], page: 2
				))
			case ("/queue", _):
				let entities = saved
					? [Fixtures.article(id: "shared"), Fixtures.article(id: "a1"), Fixtures.article(id: "a2")]
					: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")]
				return .json(200, Fixtures.collection(entitiesJSON: entities, extraLinks: nextLink))
			default:
				return .json(404, "{}")
			}
		}
		let unseenSave = UnseenSave(containerURL: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), unseenSave: unseenSave)
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")

		saved = true
		unseenSave.record()
		await viewModel.handleForeground()

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["shared", "a1", "a2"],
			"a recorded share-sheet save resets the deep-scrolled list to the first page, where the new link is"
		)
		XCTAssertFalse(unseenSave.exists, "the reload consumed the marker — the next return holds position again")
	}

	/// A three-page readlist.
	private func threePageHandler(
		holdingPage3Until gate: DispatchSemaphore? = nil
	) -> (URLRequest, Data) -> StubURLProtocol.Stub {
		return { request, _ in
			let url = request.url
			switch (url?.path, url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query?.contains("page=3") == true:
				let page3 = StubURLProtocol.Stub.json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a5"), Fixtures.article(id: "a6")], page: 3
				))
				guard let gate else { return page3 }
				return page3.held(until: gate)
			case ("/queue", let query) where query?.contains("page=2") == true:
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?page=3\" }",
					page: 2
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")],
					extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?page=2\" }"
				))
			default:
				return .json(404, "{}")
			}
		}
	}

	func testHandleForegroundWithAPendingSaveStepsAsideForAnInFlightPageLoad() async throws {
		// A pending-save reset that ran while `loadMore` had a page in flight would
		// let the stale append land on top of the fresh first page — a gap where
		// the boundary row was and a cursor pointing past rows never shown. The
		// reset waits for the next return instead, and the marker survives for it.
		let page3Held = DispatchSemaphore(value: 0)
		StubURLProtocol.setHandler(threePageHandler(holdingPage3Until: page3Held))
		let unseenSave = UnseenSave(containerURL: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), unseenSave: unseenSave)
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")
		unseenSave.record()

		let requestsBefore = StubURLProtocol.records.count
		let pageLoad = Task { await viewModel.loadMore() }
		await awaitRecordedRequests(requestsBefore + 1)
		await viewModel.handleForeground()
		page3Held.signal()
		await pageLoad.value

		let firstPageGETs = StubURLProtocol.records(path: "/queue").filter { $0.request.url?.query == nil }.count
		XCTAssertEqual(firstPageGETs, 1, "the setup read is the only first-page read; the foreground stepped aside")
		XCTAssertTrue(unseenSave.exists, "the marker survives, so the next return performs the reset")
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4", "a5", "a6"],
			"the list is exactly what the page loads composed — no reset landed under the append"
		)
	}

	func testHandleForegroundWithAPendingSaveStepsAsideForAnInFlightFirstPageLoad() async throws {
		// The same rule against the other in-flight load: a pull-to-refresh already
		// on the wire owns the first-page read, and its response consumes the marker.
		StubURLProtocol.setHandler(threePageHandler())
		let unseenSave = UnseenSave(containerURL: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), unseenSave: unseenSave)
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")
		unseenSave.record()

		let firstPageHeld = DispatchSemaphore(value: 0)
		let handler = threePageHandler()
		var firstPageRequests = 0
		StubURLProtocol.setHandler { request, body in
			let stub = handler(request, body)
			guard request.url?.path == "/queue", request.url?.query == nil else { return stub }
			firstPageRequests += 1
			return firstPageRequests == 1 ? stub.held(until: firstPageHeld) : stub
		}
		let requestsBefore = StubURLProtocol.records.count
		let pull = Task { await viewModel.refresh() }
		var gateReleased = false
		defer { if !gateReleased { firstPageHeld.signal() } }
		await awaitRecordedRequests(requestsBefore + 2)
		XCTAssertTrue(viewModel.isLoading, "precondition: the pull-to-refresh is still in flight")
		await viewModel.handleForeground()
		firstPageHeld.signal()
		gateReleased = true
		await pull.value

		let firstPageGETs = StubURLProtocol.records(path: "/queue").filter { $0.request.url?.query == nil }.count
		XCTAssertEqual(firstPageGETs, 2, "setup's read plus the pull-to-refresh — the foreground did not add a third")
		XCTAssertFalse(unseenSave.exists, "the pull-to-refresh showed first-page truth and consumed the marker")
	}

	func testAFailedForegroundResetKeepsThePendingSaveMarkerForTheNextReturn() async throws {
		// If the reset's first-page read fails, nothing new was shown, so the marker
		// must remain — otherwise a transient error would silently forfeit the
		// automatic refresh for that save.
		let nextLink = """
			,{ "rel": ["next"], "href": "/queue?page=2" }
			"""
		var serverDown = false
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query?.contains("page=2") == true:
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")], page: 2
				))
			case ("/queue", _):
				if serverDown { return .json(500, "{}") }
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")], extraLinks: nextLink
				))
			default:
				return .json(404, "{}")
			}
		}
		let unseenSave = UnseenSave(containerURL: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), unseenSave: unseenSave)
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")

		unseenSave.record()
		serverDown = true
		await viewModel.handleForeground()

		XCTAssertNotNil(viewModel.errorText, "the failed read is surfaced like any other failed refresh")
		XCTAssertTrue(unseenSave.exists, "nothing new was shown, so the save is still owed a refresh")
	}

	func testAPaginatedAppendLeavesThePendingSaveMarkerAlone() async {
		// Loading a deeper page shows more of the same list, never a fresh first
		// page, so it must not consume the marker: the save is still unseen.
		let nextLink = """
			,{ "rel": ["next"], "href": "/queue?page=2" }
			"""
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query?.contains("page=2") == true:
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")], page: 2
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")], extraLinks: nextLink
				))
			default:
				return .json(404, "{}")
			}
		}
		let unseenSave = UnseenSave(containerURL: TestSupport.temporaryContainer())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), unseenSave: unseenSave)
		await viewModel.refresh()
		unseenSave.record()

		await viewModel.loadMore()

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"])
		XCTAssertTrue(unseenSave.exists, "an append is not first-page truth — the save is still owed a refresh")
	}

	func testFirstPageLoadClearsAPendingSaveMarker() async {
		// A save recorded while the app was dead is surfaced by the launch load
		// itself, so the marker must not survive it — otherwise the first paginated
		// return after launch would reset the list with nothing new to show.
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}
		let unseenSave = UnseenSave(containerURL: TestSupport.temporaryContainer())
		unseenSave.record()
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), unseenSave: unseenSave)

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"], "the launch load itself surfaces the save")
		XCTAssertFalse(
			unseenSave.exists,
			"first-page truth consumes the marker, so a later paginated return will not reset an already-current list"
		)
	}

	func testAStoredListShownOfflineLeavesThePendingSaveForTheReturnOnline() async throws {
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		try storeSnapshot(
			Fixtures.collection(
				entitiesJSON: [Fixtures.article(id: "a1")],
				extraLinks: ",{ \"rel\": [\"next\"], \"href\": \"/queue?readlist=main&page=2\" }"
			),
			href: "/queue?readlist=main",
			in: container
		)
		try storeSnapshot(
			Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a2")], page: 2),
			href: "/queue?readlist=main&page=2",
			in: container
		)
		var online = false
		StubURLProtocol.setHandler { _, _ in
			guard online else { throw URLError(.notConnectedToInternet) }
			return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "shared"), Fixtures.article(id: "a1")]))
		}
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?readlist=main")
		let unseenSave = UnseenSave(containerURL: TestSupport.temporaryContainer())
		unseenSave.record()
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(), unseenSave: unseenSave, defaults: defaults, offlineContainer: container
		)
		await viewModel.loadIfNeeded()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"], "precondition: two stored pages are on screen offline")
		XCTAssertTrue(unseenSave.exists, "a stored copy predates the save, so the save is still owed a refresh")

		online = true
		await viewModel.handleForeground()

		XCTAssertEqual(viewModel.articles.map(\.id), ["shared", "a1"], "the return online shows the save")
		XCTAssertNil(viewModel.errorText, "and the list is back on server truth")
		XCTAssertFalse(unseenSave.exists)
	}

	// MARK: - Web sheet dismissal

	/// A two-page readlist behind a flippable "account deleted" switch: once flipped,
	/// the server behaves as `POST /account/delete` leaves it — every authenticated
	/// call 401s and the token refresh is rejected (all sessions destroyed, all
	/// OAuth tokens revoked).
	private func deletableAccountHandler(
		accountDeleted: @escaping () -> Bool
	) -> (URLRequest, Data) -> StubURLProtocol.Stub {
		let nextLink = """
			,{ "rel": ["next"], "href": "/queue?page=2" }
			"""
		return { request, _ in
			let url = request.url
			if accountDeleted() {
				return url?.path == "/oauth/token" ? .json(400, "{\"error\":\"invalid_grant\"}") : .json(401, "{}")
			}
			switch (url?.path, url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query?.contains("page=2") == true:
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")], page: 2
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")], extraLinks: nextLink
				))
			default:
				return .json(404, "{}")
			}
		}
	}

	func testWebSheetDismissalOnADeletedAccountFunnelsIntoOnSessionExpired() async {
		// The user confirmed the account deletion inside the web sheet. Closing the
		// sheet must discover the dead session immediately — even deep-scrolled,
		// where the foreground converge is zero-network — and funnel into the
		// existing onSessionExpired sign-out, rather than leaving the deleted
		// account's cached list looking signed-in for the rest of the process.
		var accountDeleted = false
		StubURLProtocol.setHandler(deletableAccountHandler(accountDeleted: { accountDeleted }))
		var sessionExpired = false
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(),
			onSessionExpired: { sessionExpired = true }
		)
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")

		accountDeleted = true
		await viewModel.handleWebSheetDismissal()

		XCTAssertTrue(
			sessionExpired,
			"the dismissal probe 401s against the deleted account, the refresh is rejected, and the failure reuses the existing onSessionExpired → forceLogout path"
		)
		XCTAssertEqual(
			StubURLProtocol.records(path: "/oauth/token").count, 1,
			"the probe went through the normal 401 plumbing: one refresh attempt, rejected because deletion revoked the tokens"
		)
	}

	func testWebSheetDismissalOnADeepScrolledListAdoptsTheServersCollection() async {
		let nextLink = """
			,{ "rel": ["next"], "href": "/queue?page=2" }
			"""
		var page1GETs = 0
		StubURLProtocol.setHandler { request, _ in
			let url = request.url
			switch (url?.path, url?.query) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", let query) where query?.contains("page=2") == true:
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a3"), Fixtures.article(id: "a4")], page: 2
				))
			case ("/queue", _):
				page1GETs += 1
				return page1GETs == 1
					? .json(200, Fixtures.collection(
						entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")], extraLinks: nextLink
					))
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "zzz")]))
			default:
				return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2", "a3", "a4"], "precondition: two pages are loaded")

		await viewModel.handleWebSheetDismissal()

		XCTAssertEqual(page1GETs, 2, "the dismissal probe hits the network even when deep-scrolled")
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["zzz"],
			"the probe's body is adopted, not discarded: the re-read collection advertises no next page, so that one page is the whole list"
		)
	}

	func testWebSheetDismissalOnAShallowListConvergesWithTheServer() async {
		// Closing the web sheet near the top adopts the fresh first page, so a
		// change the sheet's own page made (an item saved via the /save page, s1)
		// appears immediately — the probe doubles as the foreground reconciliation.
		let postDismissal = Fixtures.collection(
			entitiesJSON: [
				Fixtures.article(id: "a1"), Fixtures.article(id: "a2"), Fixtures.article(id: "s1"),
			],
			total: 3
		)
		StubURLProtocol.setHandler(markReadHandler(laterReadlist: postDismissal) { _ in .redirect(to: "/queue") })
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"])

		await viewModel.handleWebSheetDismissal()

		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "a2", "s1"],
			"a shallow list adopts the post-dismissal server truth, so a change made inside the sheet shows without pull-to-refresh"
		)
	}

	// MARK: - Reader

	private func article(readHref: String?, id: String = "a1") -> Article {
		Article(
			id: id, url: "https://example.com/x", title: "X", siteName: nil, excerpt: nil,
			imageURL: nil, readTimeLabel: nil, isRead: false, savedAt: nil, contentVersion: nil,
			contentState: nil, actions: [], links: [], readHref: readHref, processing: nil, notice: nil
		)
	}

	func testOpenReaderPublishesPresentationWithResolvedURLAndPlatformParam() {
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		viewModel.openReader(for: article(readHref: "/queue/a1/view"))

		let presentation = viewModel.readerPresentation
		XCTAssertEqual(presentation?.articleId, "a1")
		XCTAssertEqual(
			presentation?.readerURL.absoluteString,
			"\(AppConfig.serverBaseURL)/queue/a1/view?platform=ios",
			"the app appends ?platform=ios so the server renders the reader chromeless in the webview"
		)
	}

	func testOpenReaderIsANoOpWhenArticleHasNoReadHref() {
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		viewModel.openReader(for: article(readHref: nil))

		XCTAssertNil(viewModel.readerPresentation, "a row with no read link is read-only")
	}

	func testOpenReaderIsANoOpForForeignSchemeReadHref() {
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		viewModel.openReader(for: article(readHref: "mailto:hi@example.com"))

		XCTAssertNil(viewModel.readerPresentation, "an href the client can't act on is treated as absent")
	}

	func testTheReaderOpensTheExactURLADownloadForOfflineStores() throws {
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		viewModel.openReader(for: article(readHref: "/queue/a1/view?readlist=work"))

		let opened = try XCTUnwrap(viewModel.readerPresentation?.readerURL)
		let prefetched = try XCTUnwrap(
			ReaderRequest.prefetch(readHref: "/queue/a1/view?readlist=work", baseURL: AppConfig.serverBaseURL)?.url
		)
		XCTAssertEqual(opened.absoluteString, "\(AppConfig.serverBaseURL)/queue/a1/view?readlist=work&platform=ios")
		XCTAssertEqual(opened, prefetched, "WebKit keys its stored copy by URL, so the open must ask for the URL the download stored")
	}

	func testMintReaderSessionReturnsCookieOnSuccess() async {
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "hutch_sid=sess-xyz; Path=/; HttpOnly"])
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		let mint = await viewModel.mintReaderSession()

		guard case .minted(let cookies) = mint else {
			return XCTFail("a successful bootstrap concludes .minted, got \(mint)")
		}
		XCTAssertEqual(cookies.first?.value, "sess-xyz")
		XCTAssertNil(viewModel.errorText)
	}

	func testMintReaderSessionConcludesFailedAndSurfacesErrorOnFailure() async {
		StubURLProtocol.setHandler { _, _ in
			.json(500, Fixtures.sirenError(code: "boom", message: "nope"))
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		let mint = await viewModel.mintReaderSession()

		XCTAssertEqual(mint, .failed, "a failed bootstrap concludes .failed, so the sheet shows its unavailable view")
		XCTAssertNotNil(viewModel.errorText)
	}

	func testMintReaderSessionConcludesSupersededWhenTheOpenWasCancelled() async {
		StubURLProtocol.setHandler { _, _ in
			.json(500, Fixtures.sirenError(code: "boom", message: "nope"))
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		// Switching articles cancels the superseded open's mint task; the mint only
		// runs once cancellation is already observed, so whatever the bootstrap throws
		// belongs to an open nobody is watching.
		let supersededMint = Task { () -> ReaderSessionMint in
			while !Task.isCancelled { await Task.yield() }
			return await viewModel.mintReaderSession()
		}
		supersededMint.cancel()
		let mint = await supersededMint.value

		XCTAssertEqual(mint, .superseded, "a cancelled mint belongs to an open the user already left")
		XCTAssertNil(viewModel.errorText, "a superseded open is not a failure to surface")
	}

	func testMintReaderSessionOpensTheReaderOfflineWhenThereIsNoConnection() async {
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		let mint = await viewModel.mintReaderSession()

		XCTAssertEqual(mint, .offline, "with no connection the reader opens on the copy WebKit already stored")
		XCTAssertNil(viewModel.errorText, "the reader sheet shows the offline banner itself; the list banner waits for the list's own read")
	}

	func testMintReaderSessionOpensTheReaderOfflineWhenTheServerTakesTooLong() async {
		StubURLProtocol.setHandler { _, _ in throw URLError(.timedOut) }
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		let mint = await viewModel.mintReaderSession()

		XCTAssertEqual(mint, .offline, "a flaky connection falls back to the stored copy the same way a dead one does")
		XCTAssertNil(viewModel.errorText)
	}

	func testMintReaderSessionOpensTheReaderOfflineWhenTheSessionRefreshCannotReachTheServer() async {
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/oauth/token" { throw URLError(.timedOut) }
			return .json(401, "{}")
		}
		var expired = false
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), onSessionExpired: { expired = true })

		let mint = await viewModel.mintReaderSession()

		XCTAssertEqual(mint, .offline, "an expired bearer on a flaky connection still opens the stored copy")
		XCTAssertNil(viewModel.errorText)
		XCTAssertFalse(expired, "a refresh that never reached the server is not a rejected session")
	}

	func testAListReadWhoseSessionRefreshCannotReachTheServerShowsTheStoredList() async {
		var bearerExpired = false
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/oauth/token" { throw URLError(.notConnectedToInternet) }
			if bearerExpired { return .json(401, "{}") }
			return StubURLProtocol.Stub(
				status: 200,
				headers: [
					"Content-Type": AppConfig.sirenMediaType, "Cache-Control": "private, max-age=3600",
					"Date": TestSupport.httpDate(Date()),
				],
				body: Data(Fixtures.collection(entitiesJSON: [Fixtures.article(id: "kept")]).utf8)
			).storable()
		}
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?readlist=main")
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)
		await viewModel.loadIfNeeded()
		XCTAssertNil(viewModel.errorText, "precondition: the launch read the list online")

		bearerExpired = true
		await viewModel.refresh()

		XCTAssertEqual(viewModel.articles.map(\.id), ["kept"], "the stored list stays on screen")
		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText, "under the offline banner, not a session error")
	}

	private func storeSnapshot(
		_ json: String,
		href: String?,
		in container: AppGroupContainer,
		savedAt: Date = Date()
	) throws {
		let body = Data(json.utf8)
		let page = ReadlistPage(collection: try JSONDecoder().decode(SirenCollection.self, from: body), sirenBody: body)
		OfflineReadlistSnapshot(container: container).save(page, href: href, savedAt: savedAt)
	}

	func testAListReadThatCannotReachTheServerShowsTheOfflineBanner() async {
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText)
	}

	func testTheFirstListReadThatReachesTheServerClearsTheOfflineBanner() async {
		var online = false
		StubURLProtocol.setHandler { request, _ in
			guard online else { throw URLError(.notConnectedToInternet) }
			if request.url?.path == "/" { return .redirect(to: "/queue") }
			return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText, "precondition: the offline read set the banner")

		online = true
		await viewModel.refresh()

		XCTAssertNil(viewModel.errorText, "the list is back on server truth, so the offline banner goes")
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"])
	}

	private func launchRemembering(
		_ href: String,
		storedArticleIds: [String]? = nil
	) throws -> (ReadingListViewModel, UserDefaults) {
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: href)
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		if let storedArticleIds {
			try storeSnapshot(
				Fixtures.collection(entitiesJSON: storedArticleIds.map { Fixtures.article(id: $0) }),
				href: href,
				in: container
			)
		}
		return (
			makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, offlineContainer: container),
			defaults
		)
	}

	func testALaunchThatCannotReachTheServerShowsTheStoredListUnderTheOfflineBanner() async throws {
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }
		let (viewModel, _) = try launchRemembering("/queue?readlist=main", storedArticleIds: ["a1", "a2"])

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"], "the list kept from the last online read is what the reader sees offline")
		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText, "and the reader is told it may be out of date")
		XCTAssertEqual(
			requestedHrefs(), ["/"],
			"the server is always asked first; the stored copy answers only once the server cannot be reached"
		)
		XCTAssertTrue(viewModel.isOffline)

		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))
		let mint = await viewModel.mintReaderSession()

		XCTAssertEqual(
			viewModel.readerPresentation?.readerURL,
			ReaderRequest.url(readHref: "/queue/a1/view", baseURL: AppConfig.serverBaseURL),
			"a stored row opens the same reader URL an online row does"
		)
		XCTAssertEqual(mint, .offline, "so the reader opens on the copy WebKit stored for that article")
	}

	func testRecoveredHandPickedArticleOpensAndCanBeRemovedAfterAnOfflineRefresh() async throws {
		let scope = "/queue?scope=hand-picked"
		let readHref = "/queue/recovered/view?scope=hand-picked"
		let action = """
		{"name":"remove-from-hand-picked","title":"Remove from Hand Picked","href":"/picks/remove?scope=hand-picked","method":"POST","type":"application/x-www-form-urlencoded","fields":[{"name":"pickGesture","type":"hidden","value":"the original choice"}]}
		"""
		let article = Fixtures.article(id: "recovered")
			.replacingOccurrences(of: "\"/queue/recovered/view\"", with: "\"\(readHref)\"")
			.replacingOccurrences(of: "\"actions\": [", with: "\"actions\": [\(action),")
		var online = false
		var removed = false
		StubURLProtocol.setHandler { request, _ in
			guard online else { throw URLError(.notConnectedToInternet) }
			if request.url?.path == "/" { return .redirect(to: scope) }
			guard request.url?.query == "scope=hand-picked" else { return .json(404, "{}") }
			if request.url?.path == "/picks/remove" {
				removed = true
				return .redirect(to: scope)
			}
			let json = Fixtures.collection(entitiesJSON: removed ? [] : [article])
			return .json(200, json.replacingOccurrences(of: "/queue?page=1", with: scope))
		}
		let (model, _) = try launchRemembering(scope, storedArticleIds: ["old"])
		await model.loadIfNeeded()
		XCTAssertTrue(model.isOffline)
		XCTAssertEqual(model.articles.map(\.id), ["old"])

		online = true
		await model.refresh()
		XCTAssertFalse(model.isOffline)
		XCTAssertEqual(model.articles.map(\.id), ["recovered"])
		let row = try XCTUnwrap(model.articles.first)
		model.openReader(for: row)
		XCTAssertEqual(model.readerPresentation?.readerURL, ReaderRequest.url(readHref: readHref, baseURL: AppConfig.serverBaseURL))
		let remove = try XCTUnwrap(row.rowControls.first { $0.token == "remove-from-hand-picked" }?.action)
		await model.invoke(remove)
		let post = try XCTUnwrap(StubURLProtocol.records(path: "/picks/remove").first)
		XCTAssertEqual(TestSupport.formFields(post.body)["pickGesture"], "the original choice")
		XCTAssertTrue(model.articles.isEmpty)
	}

	func testTheListReadOnlineIsWhatAnOfflineRefreshShows() async {
		var online = true
		StubURLProtocol.setHandler { _, _ in
			guard online else { throw URLError(.notConnectedToInternet) }
			return StubURLProtocol.Stub(
				status: 200,
				headers: [
					"Content-Type": AppConfig.sirenMediaType, "Cache-Control": "private, max-age=3600",
					"Date": TestSupport.httpDate(Date()),
				],
				body: Data(Fixtures.collection(entitiesJSON: [Fixtures.article(id: "kept")]).utf8)
			).storable()
		}
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?readlist=main")
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)
		await viewModel.loadIfNeeded()
		XCTAssertNil(viewModel.errorText, "precondition: the launch read the list online")

		online = false
		await viewModel.refresh()

		XCTAssertEqual(viewModel.articles.map(\.id), ["kept"], "the copy the online read left behind is what the reader keeps")
		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText)
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy },
			[.reloadIgnoringLocalCacheData, .reloadRevalidatingCacheData, .reloadRevalidatingCacheData]
		)
	}

	func testAListReadThatTimedOutShowsTheStoredListUnderTheOfflineBanner() async {
		var stalled = false
		StubURLProtocol.setHandler { _, _ in
			if stalled { throw URLError(.timedOut) }
			return StubURLProtocol.Stub(
				status: 200,
				headers: [
					"Content-Type": AppConfig.sirenMediaType, "Cache-Control": "private, max-age=3600",
					"Date": TestSupport.httpDate(Date()),
				],
				body: Data(Fixtures.collection(entitiesJSON: [Fixtures.article(id: "kept")]).utf8)
			).storable()
		}
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?readlist=main")
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)
		await viewModel.loadIfNeeded()
		XCTAssertNil(viewModel.errorText, "precondition: the launch read the list online")

		stalled = true
		await viewModel.refresh()

		XCTAssertEqual(viewModel.articles.map(\.id), ["kept"], "a read that gave up after ten silent seconds keeps the stored list on screen")
		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText, "under the offline banner, exactly as for a dropped connection")
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy },
			[.reloadIgnoringLocalCacheData, .reloadRevalidatingCacheData, .reloadRevalidatingCacheData]
		)
		XCTAssertEqual(StubURLProtocol.records.prefix(2).map(\.request.timeoutInterval), [10, 10])
	}

	private func launchOffline(
		firstPage: [String],
		secondPage: [String]? = nil,
		recording record: (OfflineDownloadManifest) -> Void = { _ in }
	) throws -> ReadingListViewModel {
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }
		let href = "/queue?readlist=main"
		let secondHref = "/queue?readlist=main&page=2"
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: href)
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		let next = secondPage.map { _ in ",{ \"rel\": [\"next\"], \"href\": \"\(secondHref)\" }" } ?? ""
		try storeSnapshot(Fixtures.collection(entitiesJSON: firstPage, extraLinks: next), href: href, in: container)
		if let secondPage {
			try storeSnapshot(Fixtures.collection(entitiesJSON: secondPage, page: 2), href: secondHref, in: container)
		}
		record(OfflineDownloadManifest(container: container))
		return makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, offlineContainer: container)
	}

	func testAStoredListShowsTheContentBannerWhenAShownArticleWasRecordedWithoutContent() async throws {
		let viewModel = try launchOffline(firstPage: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")]) {
			$0.recordDownloaded(articleId: "a1", contentVersion: "v1", contentState: .unavailable)
		}

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText)
		XCTAssertEqual(
			viewModel.contentBannerText,
			"Readplace couldn't get the content of some of these articles, so they can't be read offline."
		)
	}

	func testAStoredListShowsTheContentBannerWhenAStoredRowWasRenderedStillProcessing() async throws {
		let viewModel = try launchOffline(firstPage: [Fixtures.article(id: "a1", contentState: "processing")])

		await viewModel.loadIfNeeded()

		XCTAssertEqual(
			viewModel.contentBannerText,
			"Some of these articles weren't downloaded with their content. Open them when you're back online to read them."
		)
	}

	func testAnAppendedStoredPageOfAvailableArticlesKeepsTheContentBannerAnEarlierRowNeeds() async throws {
		let viewModel = try launchOffline(
			firstPage: [Fixtures.article(id: "a1")],
			secondPage: [Fixtures.article(id: "a2", contentState: "available")]
		) {
			$0.recordDownloaded(articleId: "a1", contentVersion: "v1", contentState: .unavailable)
		}
		await viewModel.loadIfNeeded()
		XCTAssertEqual(viewModel.contentBannerText, OfflineReading.listUnavailableText, "precondition: page 1 needs the banner")

		await viewModel.loadMore()

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1", "a2"])
		XCTAssertEqual(viewModel.contentBannerText, OfflineReading.listUnavailableText)
	}

	func testAnAppendedStoredPageWithAnUnavailableArticleShowsTheContentBanner() async throws {
		let viewModel = try launchOffline(
			firstPage: [Fixtures.article(id: "a1", contentState: "available")],
			secondPage: [Fixtures.article(id: "a2", contentState: "unavailable")]
		)
		await viewModel.loadIfNeeded()
		XCTAssertNil(viewModel.contentBannerText, "precondition: page 1 has content for every row")

		await viewModel.loadMore()

		XCTAssertEqual(viewModel.contentBannerText, OfflineReading.listUnavailableText)
	}

	func testAnArticleThatLeftTheListNoLongerKeepsTheContentBannerOn() async throws {
		let viewModel = try launchOffline(firstPage: [Fixtures.article(id: "a1")]) {
			$0.recordDownloaded(articleId: "gone", contentVersion: "v1", contentState: .unavailable)
		}

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText, "the standard offline banner shows")
		XCTAssertNil(viewModel.contentBannerText, "and alone, because the unavailable article is no longer shown")
	}

	func testTheReaderIsPresentedWithTheContentStateRecordedForItsArticle() async throws {
		let viewModel = try launchOffline(firstPage: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")]) {
			$0.recordDownloaded(articleId: "a1", contentVersion: "v1", contentState: .unavailable)
			$0.recordDownloaded(articleId: "a2", contentVersion: "v1", contentState: .available)
		}
		await viewModel.loadIfNeeded()

		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first { $0.id == "a1" }))
		XCTAssertEqual(viewModel.readerPresentation?.contentState, .unavailable)

		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first { $0.id == "a2" }))
		XCTAssertEqual(viewModel.readerPresentation?.contentState, .available)
	}

	func testAnOfflineLaunchDoesNotShowAListStoredMoreThanThirtyDaysAgo() async throws {
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue?readlist=main")
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		try storeSnapshot(
			Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]),
			href: "/queue?readlist=main",
			in: container,
			savedAt: Date(timeIntervalSinceNow: -31 * 24 * 60 * 60)
		)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, offlineContainer: container)

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.articles.map(\.id), [], "a list the server has not confirmed for thirty days is not shown, so no stored copy is permanent")
		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText)
	}

	nonisolated private static func storableList(_ articleId: String) -> StubURLProtocol.Stub {
		StubURLProtocol.Stub(
			status: 200,
			headers: [
				"Content-Type": AppConfig.sirenMediaType, "Cache-Control": "private, max-age=3600",
				"Date": TestSupport.httpDate(Date()),
			],
			body: Data(Fixtures.collection(
				entitiesJSON: [Fixtures.article(id: articleId)],
				tabsJSON: Fixtures.tabs(current: "unread"),
				readlistsJSON: Fixtures.readlists(current: "/queue")
			).utf8)
		).storable()
	}

	func testAnOfflineLaunchShowsTheCopyTheLastReadOfTheLandingTabKept() async {
		var listVersion = "seen-at-launch"
		StubURLProtocol.setHandler { _, _ in Self.storableList(listVersion) }
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue")
		let first = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, offlineContainer: container)
		await first.loadIfNeeded()
		listVersion = "seen-at-refresh"
		await first.refresh()
		XCTAssertEqual(first.articles.map(\.id), ["seen-at-refresh"], "precondition: a later read refreshed the list")

		StubURLProtocol.reset()
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }
		let relaunched = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, offlineContainer: container)
		await relaunched.loadIfNeeded()

		XCTAssertEqual(
			relaunched.articles.map(\.id), ["seen-at-refresh"],
			"the launch opens on the landing tab every later read kept fresh, not on the copy the previous launch left"
		)
		XCTAssertEqual(relaunched.errorText, OfflineReading.bannerText)
		XCTAssertEqual(requestedHrefs(), ["/"])
	}

	func testAnOfflineLaunchWhoseLandingTabWasNeverStoredShowsTheReadlistsCopy() async throws {
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }
		let defaults = TestSupport.ephemeralDefaults()
		LastViewedReadlist(defaults: defaults).remember(href: "/queue")
		LastViewedReadlist(defaults: defaults).remember(landingTabHref: "/queue?status=unread")
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		try storeSnapshot(Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]), href: "/queue", in: container)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, offlineContainer: container)

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"], "a first session read only the readlist, and that copy is still shown")
		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText)
		XCTAssertEqual(requestedHrefs(), ["/"])
	}

	func testAnOnlineReadRemembersTheReadlistsLandingTab() async {
		StubURLProtocol.setHandler { _, _ in Self.storableList("a1") }
		let defaults = TestSupport.ephemeralDefaults()
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults)

		await viewModel.refresh()

		XCTAssertEqual(LastViewedReadlist(defaults: defaults).href, "/queue")
		XCTAssertEqual(LastViewedReadlist(defaults: defaults).landingTabHref, "/queue?status=unread")
	}

	func testALaunchWithNothingStoredStillShowsTheOfflineBanner() async throws {
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }
		let (viewModel, defaults) = try launchRemembering("/queue?readlist=main")

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText)
		XCTAssertEqual(viewModel.articles.map(\.id), [])
		XCTAssertTrue(viewModel.isOffline, "so the empty list says it is offline rather than that nothing was saved")
		XCTAssertEqual(
			requestedHrefs(), ["/"],
			"only the Home discovery request is sent"
		)
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadIgnoringLocalCacheData]
		)
		XCTAssertEqual(LastViewedReadlist(defaults: defaults).href, "/queue?readlist=main", "the next launch still opens on it")
	}

	func testAServerErrorIsShownRatherThanTheStoredList() async throws {
		StubURLProtocol.setHandler { _, _ in .json(500, "{}") }
		let (viewModel, _) = try launchRemembering("/queue?readlist=main", storedArticleIds: ["a1"])

		await viewModel.loadIfNeeded()

		XCTAssertEqual(viewModel.errorText, "Server error 500.", "a server that answered is not an offline device")
		XCTAssertEqual(viewModel.articles.map(\.id), [], "so the stored copy is not passed off as the server's answer")
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadIgnoringLocalCacheData]
		)
	}

	func testTheFirstListReadBackOnlineReplacesTheStoredList() async throws {
		var online = false
		StubURLProtocol.setHandler { _, _ in
			guard online else { throw URLError(.notConnectedToInternet) }
			return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "fresh")]))
		}
		let (viewModel, _) = try launchRemembering("/queue?readlist=main", storedArticleIds: ["a1"])
		await viewModel.loadIfNeeded()
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"], "precondition: the launch showed the stored list")

		online = true
		await viewModel.refresh()

		XCTAssertEqual(viewModel.articles.map(\.id), ["fresh"])
		XCTAssertNil(viewModel.errorText, "the list is back on server truth, so the offline banner goes")
		XCTAssertFalse(viewModel.isOffline)
	}

	func testRapidlySwitchingArticlesLeavesTheSecondArticleOpenable() async {
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "hutch_sid=sess-b; Path=/; HttpOnly"])
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		viewModel.openReader(for: article(readHref: "/queue/a1/view", id: "a1"))
		let supersededMint = Task { () -> ReaderSessionMint in
			while !Task.isCancelled { await Task.yield() }
			return await viewModel.mintReaderSession()
		}
		supersededMint.cancel()
		let firstOpen = await supersededMint.value

		viewModel.openReader(for: article(readHref: "/queue/b1/view", id: "b1"))
		let secondOpen = await viewModel.mintReaderSession()

		XCTAssertEqual(
			ReaderBootstrap(after: firstOpen), .loading,
			"the superseded first open stays retryable — it must not brand the reader \"Couldn't open the reader\""
		)
		guard case .minted(let cookies) = secondOpen else {
			return XCTFail("the second article's own mint concludes .minted, got \(secondOpen)")
		}
		XCTAssertEqual(cookies.first?.value, "sess-b", "the second open is authenticated by its own fresh session")
		XCTAssertEqual(viewModel.readerPresentation?.articleId, "b1")
		XCTAssertNil(viewModel.errorText)
	}

	private func blockedCaptureHandler(
		laterReadlist: String? = nil,
		readlistGETsBeforeTheHealReconciles: Int = 2,
		saveContentStub: @escaping () -> StubURLProtocol.Stub = { .json(201, Fixtures.article(id: "a1")) }
	) -> (URLRequest, Data) -> StubURLProtocol.Stub {
		var readlistGETs = 0
		return { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				readlistGETs += 1
				if readlistGETs > readlistGETsBeforeTheHealReconciles, let laterReadlist { return .json(200, laterReadlist) }
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			case "/queue/save-content":
				return saveContentStub()
			default:
				return .json(404, "{}")
			}
		}
	}

	private func htmlCaptor(_ rawHtml: String?) -> FakeHTMLCaptor {
		FakeHTMLCaptor(page: CapturedPage(rawHtml: rawHtml, title: "Captured", mediaType: "text/html", mainFrameStatus: 200))
	}

	func testCapturingTheOpenBlockedArticleUploadsItAndReconcilesTheList() async throws {
		let postHeal = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "h1")], total: 2
		)
		StubURLProtocol.setHandler(blockedCaptureHandler(laterReadlist: postHeal))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))

		let ending = await viewModel.captureBlockedArticle(with: htmlCaptor("<html>captured in the app</html>"))

		XCTAssertEqual(ending, .copied, "an uploaded capture ends with a copy on its way")

		let upload = try XCTUnwrap(StubURLProtocol.records(path: "/queue/save-content").first)
		let parts = TestSupport.multipartParts(
			contentType: upload.request.value(forHTTPHeaderField: "Content-Type"),
			body: upload.body
		)
		XCTAssertEqual(
			parts.first { $0.name == "url" }?.text, "https://example.com/post",
			"the capture is keyed on the open row's own url, never the reader url hosting it"
		)
		XCTAssertEqual(parts.first { $0.name == "content" }?.text, "<html>captured in the app</html>")
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "h1"],
			"a landed heal reconciles the list with the server's new truth"
		)
	}

	func testCaptureIsANoOpWithoutAnOpenReader() async {
		StubURLProtocol.setHandler(blockedCaptureHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let captor = htmlCaptor("<html>hi</html>")

		let ending = await viewModel.captureBlockedArticle(with: captor)

		XCTAssertEqual(ending, .notCopied, "with no article open nothing was copied")

		XCTAssertEqual(captor.capturedURLs, [], "nothing is rendered for an article the user is not reading")
		XCTAssertTrue(StubURLProtocol.records(path: "/queue/save-content").isEmpty)
	}

	func testAnEmptyCaptureTellsTheUserAndLeavesTheListAlone() async throws {
		let postHeal = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "h1")], total: 2
		)
		StubURLProtocol.setHandler(
			blockedCaptureHandler(laterReadlist: postHeal, readlistGETsBeforeTheHealReconciles: 1)
		)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))

		let ending = await viewModel.captureBlockedArticle(with: htmlCaptor(nil))

		XCTAssertEqual(ending, .notCopied, "an empty capture uploads nothing")

		XCTAssertTrue(StubURLProtocol.records(path: "/queue/save-content").isEmpty)
		XCTAssertEqual(
			viewModel.errorText,
			"This device couldn't capture that page either — the site returned nothing to save.",
			"an origin hostile to automated fetches can refuse the on-device render too; the user is told, not left with a silent reload"
		)
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1"],
			"with nothing uploaded there is no new server truth to adopt — any re-read here would take the post-heal collection this stub serves from the second GET on"
		)
	}

	func testCaptureSurfacesTheServersRefusalToTheList() async throws {
		StubURLProtocol.setHandler(
			blockedCaptureHandler(saveContentStub: { .json(403, Fixtures.accountLockedError()) })
		)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))

		let ending = await viewModel.captureBlockedArticle(with: htmlCaptor("<html>hi</html>"))

		XCTAssertEqual(ending, .notCopied, "a refused upload leaves no copy on its way")

		XCTAssertTrue(
			viewModel.messages.first?.content.body.contains("readplace+verification@readplace.com") ?? false,
			"a refused capture reuses the same server-authored message channel every other refused write does"
		)
	}

	func testTheOpenRowIsClaimedForAnAutomaticCaptureOnlyOnce() async throws {
		StubURLProtocol.setHandler(blockedCaptureHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let row = try XCTUnwrap(viewModel.articles.first)
		viewModel.openReader(for: row)

		XCTAssertTrue(viewModel.claimAutomaticCapture(), "the first offer for an open failed article starts its rescue")

		viewModel.readerPresentation = nil
		viewModel.openReader(for: row)

		XCTAssertFalse(
			viewModel.claimAutomaticCapture(),
			"reopening the article offers the capture again, but this device already spent its one automatic attempt"
		)
	}

	func testAnOfferThatCannotStartACaptureSpendsNoAttempt() async {
		StubURLProtocol.setHandler(blockedCaptureHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		XCTAssertFalse(viewModel.claimAutomaticCapture(), "with no reader open there is no article to rescue")
		viewModel.openReader(for: article(readHref: "/queue/a1/view", id: "a1"))
		XCTAssertFalse(
			viewModel.claimAutomaticCapture(),
			"a reader open on an article the list does not hold has no row whose url the hidden render could load"
		)

		await viewModel.refresh()

		XCTAssertTrue(
			viewModel.claimAutomaticCapture(),
			"neither declined offer spent the article's attempt, so the first one that can start a capture still gets it"
		)
	}

	func testAnAutomaticCaptureNamesItsTriggerAndReconcilesTheList() async throws {
		let postHeal = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "h1")], total: 2
		)
		StubURLProtocol.setHandler(blockedCaptureHandler(laterReadlist: postHeal))
		var reported: [String] = []
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(),
			reportAutomaticCaptureFailure: { reported.append($0) }
		)
		await viewModel.refresh()
		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))

		let ending = await viewModel.captureArticleAutomatically(with: htmlCaptor("<html>captured in the app</html>"))

		XCTAssertEqual(ending, .copied, "an uploaded rescue ends with a copy on its way")

		let upload = try XCTUnwrap(StubURLProtocol.records(path: "/queue/save-content").first)
		let parts = TestSupport.multipartParts(
			contentType: upload.request.value(forHTTPHeaderField: "Content-Type"),
			body: upload.body
		)
		XCTAssertEqual(
			parts.first { $0.name == "url" }?.text, "https://example.com/post",
			"the rescue loads the open row's own url, never the reader url hosting it"
		)
		XCTAssertEqual(
			parts.first { $0.name == "captureTrigger" }?.text, "automatic",
			"nobody tapped this capture, so the server must judge it like a crawl instead of trusting it as the reader's own"
		)
		XCTAssertEqual(
			viewModel.articles.map(\.id), ["a1", "h1"],
			"a landed rescue reconciles the list exactly as a tapped one does"
		)
		XCTAssertEqual(reported, [])
	}

	func testAnAutomaticCaptureIsANoOpWithoutAnOpenReader() async {
		StubURLProtocol.setHandler(blockedCaptureHandler())
		var reported: [String] = []
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(),
			reportAutomaticCaptureFailure: { reported.append($0) }
		)
		await viewModel.refresh()
		let captor = htmlCaptor("<html>hi</html>")

		let ending = await viewModel.captureArticleAutomatically(with: captor)

		XCTAssertEqual(ending, .notCopied, "with no article open nothing was copied")

		XCTAssertEqual(captor.capturedURLs, [], "a reader closed before the render started leaves no article to render")
		XCTAssertTrue(StubURLProtocol.records(path: "/queue/save-content").isEmpty)
		XCTAssertEqual(reported, [])
	}

	func testAnEmptyAutomaticCaptureIsReportedWithoutABanner() async throws {
		let postHeal = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "h1")], total: 2
		)
		StubURLProtocol.setHandler(
			blockedCaptureHandler(laterReadlist: postHeal, readlistGETsBeforeTheHealReconciles: 1)
		)
		var reported: [String] = []
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(),
			reportAutomaticCaptureFailure: { reported.append($0) }
		)
		await viewModel.refresh()
		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))

		let ending = await viewModel.captureArticleAutomatically(with: htmlCaptor(nil))

		XCTAssertEqual(ending, .notCopied, "an empty rescue uploads nothing")

		XCTAssertEqual(
			reported, ["This device couldn't capture that page either — the site returned nothing to save."],
			"the failure goes to the log, so a capture the reader never asked for is still diagnosable"
		)
		XCTAssertNil(viewModel.errorText, "the reader never asked for this capture, so its failure is not put in front of them")
		XCTAssertEqual(viewModel.messages, [])
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"], "with nothing uploaded there is no new server truth to adopt")
	}

	func testAnAutomaticCaptureOfAnErrorPageIsReportedWithoutABanner() async throws {
		let postHeal = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "h1")], total: 2
		)
		StubURLProtocol.setHandler(
			blockedCaptureHandler(laterReadlist: postHeal, readlistGETsBeforeTheHealReconciles: 1)
		)
		var reported: [String] = []
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(),
			reportAutomaticCaptureFailure: { reported.append($0) }
		)
		await viewModel.refresh()
		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))

		let ending = await viewModel.captureArticleAutomatically(with: FakeHTMLCaptor(
			page: CapturedPage(rawHtml: "<html>captcha</html>", title: "Just a moment", mediaType: "text/html", mainFrameStatus: 403)
		))

		XCTAssertEqual(ending, .notCopied, "an error page is never uploaded as the article")

		XCTAssertEqual(
			reported, ["This device couldn't load the article either — the site answered with an error page instead of it."]
		)
		XCTAssertTrue(StubURLProtocol.records(path: "/queue/save-content").isEmpty)
		XCTAssertNil(viewModel.errorText)
		XCTAssertEqual(viewModel.messages, [])
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"])
	}

	func testAnAutomaticCaptureTheServerRefusesIsReportedWithoutItsMessages() async throws {
		let postHeal = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "h1")], total: 2
		)
		StubURLProtocol.setHandler(
			blockedCaptureHandler(
				laterReadlist: postHeal,
				saveContentStub: { .json(403, Fixtures.accountLockedError()) }
			)
		)
		var reported: [String] = []
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(),
			reportAutomaticCaptureFailure: { reported.append($0) }
		)
		await viewModel.refresh()
		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))

		let ending = await viewModel.captureArticleAutomatically(with: htmlCaptor("<html>hi</html>"))

		XCTAssertEqual(ending, .notCopied, "a refused rescue leaves no copy on its way")

		XCTAssertEqual(
			reported, ["request failed"],
			"the log line carries a fixed label, never the server's text or the article's url"
		)
		XCTAssertEqual(viewModel.messages, [], "a refusal of a capture the reader never asked for is not shown to them")
		XCTAssertNil(viewModel.errorText)
		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"])
	}

	func testAnAutomaticCaptureOnAnExpiredSessionStillSignsOut() async throws {
		StubURLProtocol.setHandler(blockedCaptureHandler())
		var expired = false
		var reported: [String] = []
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(),
			reportAutomaticCaptureFailure: { reported.append($0) },
			onSessionExpired: { expired = true }
		)
		await viewModel.refresh()
		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/oauth/token" ? .json(400, "{\"error\":\"invalid_grant\"}") : .json(401, "{}")
		}

		let ending = await viewModel.captureArticleAutomatically(with: htmlCaptor("<html>hi</html>"))

		XCTAssertEqual(ending, .notCopied, "a capture cut short by a dead session copied nothing")

		XCTAssertTrue(expired, "a dead session signs the reader out whichever capture discovered it")
		XCTAssertEqual(reported, [], "a sign-out is acted on, not logged as a failed capture")
	}

	// MARK: - Draining what the share sheet staged

	private func stagedUploadHandler() -> (URLRequest, Data) -> StubURLProtocol.Stub {
		return { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			case "/queue/save-content":
				return .json(201, Fixtures.article(id: "a1"))
			default:
				return .json(404, "{}")
			}
		}
	}

	private func stagedJob() -> UploadJob {
		UploadJob(
			id: "j1",
			url: "https://example.com/post",
			title: "A Title",
			state: .capturePending(detectedMediaType: nil),
			attempts: 0,
			nextAttemptAt: .distantPast,
			createdAt: .distantPast
		)
	}

	func testTwoForegroundsRacingOneAnotherDrainTheStagedReadlistOnce() async throws {
		StubURLProtocol.setHandler(stagedUploadHandler())
		let jobs = UploadJobStore(containerURL: TestSupport.temporaryContainer())
		try await jobs.admit(stagedJob())
		let captor = FakeHTMLCaptor(
			page: CapturedPage(rawHtml: "<html>rendered in the app</html>", title: "Rendered", mediaType: "text/html", mainFrameStatus: 200),
			delay: 0.2
		)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), jobs: jobs)

		async let first: Void = viewModel.drainStagedUploads(with: captor)
		async let second: Void = viewModel.drainStagedUploads(with: captor)
		await first
		await second

		XCTAssertEqual(captor.capturedURLs.count, 1, "a sweep already under way owns the readlist; the second one steps aside")
		XCTAssertEqual(StubURLProtocol.records(path: "/queue/save-content").count, 1)
		XCTAssertEqual(jobs.loadAll(now: Date()), [])
	}

	func testDrainingIsANoOpWithoutASharedContainer() async {
		StubURLProtocol.setHandler(stagedUploadHandler())
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: nil, mediaType: "text/html", mainFrameStatus: 200))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.drainStagedUploads(with: captor)

		XCTAssertEqual(captor.capturedURLs, [])
		XCTAssertTrue(
			StubURLProtocol.records.isEmpty,
			"a build with no App Group container has nothing staged, so a foreground costs it no round trip"
		)
	}

	// MARK: - Session expiry & warnings

	func testUnauthorizedLoadLogsOutWithoutAnErrorBanner() async {
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL,
			store: TestSupport.loggedInStore(),
			nativeUserAgent: TestSupport.nativeUserAgent,
			sessionConfiguration: TestSupport.stubbedConfiguration()
		)
		var expired = false
		let defaults = TestSupport.ephemeralDefaults()
		let shareContainer = AppGroupContainer(url: TestSupport.temporaryContainer())
		let viewModel = ReadingListViewModel(
			api: api,
			jobs: nil,
			unseenSave: nil,
			shareTarget: ShareTarget(container: shareContainer),
			lastViewed: LastViewedReadlist(defaults: defaults),
			snapshot: OfflineReadlistSnapshot(container: shareContainer),
			manifest: OfflineDownloadManifest(container: shareContainer),
			backgroundTime: FakeBackgroundTime(),
			automaticCaptureAttempts: AutomaticCaptureAttempts(defaults: defaults),
			reportAutomaticCaptureFailure: { _ in },
			now: { Date() },
			pauseBeforeRefresh: { _ in },
			reportProcessingRefreshFailure: { _ in },
			onSessionExpired: { expired = true }
		)
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/oauth/token" ? .json(400, "{\"error\":\"invalid_grant\"}") : .json(401, "{}")
		}

		await viewModel.refresh()

		XCTAssertTrue(expired, "a 401 whose refresh also fails logs the user out")
		XCTAssertNil(viewModel.errorText, "a session-expiry logout is not shown as an error banner")
	}

	func testCollectionWarningPopulatesWarningText() async {
		let warnedReadlist = """
		{
			"class": ["collection", "articles"],
			"properties": { "total": 1, "page": 1, "pageSize": 20, "warning": { "code": "not-saveable", "message": "Cannot save that link." } },
			"entities": [\(Fixtures.article(id: "a1"))],
			"links": [{ "rel": ["self"], "href": "/queue" }, { "rel": ["root"], "href": "/queue" }],
			"actions": []
		}
		"""
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/" ? .redirect(to: "/queue") : .json(200, warnedReadlist)
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(viewModel.warningText, "Cannot save that link.")
	}

	func testMintBrowserHandoffFollowsTheServersCreateBrowserHandoffAction() async throws {
		let readlistWithHandoff = """
		{
			"class": ["collection", "articles"],
			"properties": { "total": 1, "page": 1, "pageSize": 20 },
			"entities": [\(Fixtures.article(id: "a1"))],
			"links": [{ "rel": ["self"], "href": "/queue" }, { "rel": ["root"], "href": "/queue" }],
			"actions": [{ "name": "create-browser-handoff", "href": "/custom/handoff", "method": "POST" }]
		}
		"""
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/": return .redirect(to: "/queue")
			case "/queue": return .json(200, readlistWithHandoff)
			case "/custom/handoff": return .json(200, #"{"code":"from-action"}"#)
			default: return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let code = try await viewModel.mintBrowserHandoff()

		XCTAssertEqual(code, "from-action")
	}

	func testMintReaderSessionFollowsTheServersCreateSessionAction() async {
		let readlistWithSession = """
		{
			"class": ["collection", "articles"],
			"properties": { "total": 1, "page": 1, "pageSize": 20 },
			"entities": [\(Fixtures.article(id: "a1"))],
			"links": [{ "rel": ["self"], "href": "/queue" }, { "rel": ["root"], "href": "/queue" }],
			"actions": [{ "name": "create-session", "href": "/custom/session", "method": "POST" }]
		}
		"""
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/": return .redirect(to: "/queue")
			case "/queue": return .json(200, readlistWithSession)
			case "/custom/session": return StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "sess=v; Path=/"])
			default: return .json(404, "{}")
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let mint = await viewModel.mintReaderSession()

		guard case .minted(let cookies) = mint else {
			return XCTFail("the discovered create-session action mints a session, got \(mint)")
		}
		XCTAssertEqual(cookies.first?.value, "v")
		XCTAssertTrue(
			StubURLProtocol.records.contains { $0.request.url?.path == "/custom/session" },
			"the reader session mint follows the discovered create-session action, not a hard-coded route"
		)
	}

	private func offlineDownloadHandler(
		actionsJSON: String = Fixtures.collectionActions
	) -> (URLRequest, Data) throws -> StubURLProtocol.Stub {
		let tabs = Fixtures.tabs(current: "unread")
		let secondPage = ",{ \"rel\": [\"next\"], \"href\": \"/queue?status=unread&page=2\" }"
		return { request, _ in
			switch (request.url?.path, request.url?.query) {
			case ("/", _):
				return .redirect(to: "/queue?status=unread")
			case ("/queue", "status=unread&page=2"):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a2")], page: 2, actionsJSON: actionsJSON, tabsJSON: tabs
				))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1")], extraLinks: secondPage, actionsJSON: actionsJSON, tabsJSON: tabs
				))
			case ("/auth/session", _), ("/custom/session", _):
				return StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "hutch_sid=sess-offline; Path=/; HttpOnly"])
			default:
				return .json(404, "{}")
			}
		}
	}

	private func offlineProgress(_ completed: Int, of total: Int, failed: Int) -> OfflineDownloadProgress {
		OfflineDownloadProgress(completed: completed, total: total, failed: failed)
	}

	func testTheOfflineDownloadStartsFromTheListsLandingTab() async {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()

		XCTAssertEqual(viewModel.offlineDownloadHref, "/queue?status=unread")
	}

	func testThereIsNoOfflineDownloadBeforeTheListAdvertisedItsTabs() {
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		let prefetcher = FakeReaderPrefetcher()

		let task = viewModel.downloadUnreadOffline(with: [prefetcher])

		XCTAssertEqual(viewModel.offlineDownloadHref, nil)
		XCTAssertNil(task, "with no landing tab there is no list to download from")
		XCTAssertEqual(viewModel.offlineDownload, nil)
		XCTAssertEqual(prefetcher.events, [])
	}

	func testTheOfflineDownloadPublishesItsProgressAndClearsItWhenDone() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		var published: [OfflineDownloadProgress?] = []
		let subscription = viewModel.$offlineDownload.sink { published.append($0) }

		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [FakeReaderPrefetcher()]))
		await task.value
		subscription.cancel()

		XCTAssertEqual(published.prefix(3), [nil, offlineProgress(0, of: 0, failed: 0), offlineProgress(0, of: 1, failed: 0)])
		XCTAssertEqual(published.suffix(2), [offlineProgress(2, of: 2, failed: 0), nil])
		let running = published.compactMap { $0 }
		XCTAssertEqual(running.map(\.completed), running.map(\.completed).sorted(), "the count only ever goes up")
		XCTAssertEqual(running.map(\.total), running.map(\.total).sorted(), "the total grows as each page is read")
		XCTAssertNil(viewModel.errorText, "a download that stored every article has nothing to report")
	}

	func testAnOfflineDownloadThatMissedSomeArticlesSaysHowMany() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [FakeReaderPrefetcher(results: [true, false])]))
		await task.value

		XCTAssertEqual(viewModel.errorText, "1 of 2 articles couldn't be downloaded for offline reading")
		XCTAssertEqual(viewModel.offlineDownload, nil)
	}

	func testAnOfflineDownloadWithoutAConnectionShowsTheOfflineBanner() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		StubURLProtocol.setHandler { _, _ in throw URLError(.notConnectedToInternet) }

		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [FakeReaderPrefetcher()]))
		await task.value

		XCTAssertEqual(viewModel.errorText, OfflineReading.bannerText)
		XCTAssertEqual(viewModel.offlineDownload, nil)
	}

	func testAnOfflineDownloadOnAnExpiredSessionSignsOut() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		var expired = false
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), onSessionExpired: { expired = true })
		await viewModel.refresh()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/oauth/token" ? .json(400, "{\"error\":\"invalid_grant\"}") : .json(401, "{}")
		}

		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [FakeReaderPrefetcher()]))
		await task.value

		XCTAssertTrue(expired, "a 401 whose refresh also fails logs the user out")
		XCTAssertNil(viewModel.errorText, "a session-expiry logout is not shown as an error banner")
	}

	func testAnOfflineDownloadAlreadyRunningIgnoresASecondStart() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let prefetcher = FakeReaderPrefetcher()

		let first = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [prefetcher]))
		let second = viewModel.downloadUnreadOffline(with: [prefetcher])
		await first.value

		XCTAssertNil(second, "the button is disabled while a download runs, and a second start is ignored")
		XCTAssertEqual(StubURLProtocol.records(path: "/auth/session").count, 1)
		XCTAssertEqual(prefetcher.prefetched.map { $0.request.url?.path }, ["/queue/a1/view", "/queue/a2/view"])
	}

	func testCancellingTheOfflineDownloadStopsItQuietly() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let prefetcher = FakeReaderPrefetcher()
		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [prefetcher]))
		prefetcher.onPrefetch = { viewModel.cancelOfflineDownload() }

		await task.value

		XCTAssertEqual(prefetcher.prefetched.map { $0.request.url?.path }, ["/queue/a1/view"])
		XCTAssertEqual(viewModel.offlineDownload, nil)
		XCTAssertNil(viewModel.errorText, "cancelling is the reader's choice, not a failure to report")
	}

	private func holdingTheFirstArticle(_ prefetcher: FakeReaderPrefetcher) -> XCTestExpectation {
		let inFlight = expectation(description: "the first article is being fetched")
		inFlight.assertForOverFulfill = false
		prefetcher.holdsUntilCancelled = true
		prefetcher.onPrefetch = { inFlight.fulfill() }
		return inFlight
	}

	func testStoppingTheOfflineDownloadReturnsOnceItHasStopped() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let prefetcher = FakeReaderPrefetcher()
		let inFlight = holdingTheFirstArticle(prefetcher)
		viewModel.downloadUnreadOffline(with: [prefetcher])
		await fulfillment(of: [inFlight], timeout: 5)

		await viewModel.stopOfflineDownload()

		XCTAssertEqual(
			viewModel.offlineDownload, nil,
			"the download has ended by the time the stop returns, so signing out wipes the store after its last write"
		)
		XCTAssertEqual(prefetcher.events, ["prefetch /queue/a1/view"], "no further article is fetched with the session")
		XCTAssertNil(viewModel.errorText, "stopping is not a failure to report")
	}

	func testASessionThatEndsDuringTheOfflineDownloadStopsIt() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		var expired = false
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), onSessionExpired: { expired = true })
		await viewModel.refresh()
		let prefetcher = FakeReaderPrefetcher()
		let inFlight = holdingTheFirstArticle(prefetcher)
		let download = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [prefetcher]))
		await fulfillment(of: [inFlight], timeout: 5)
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/oauth/token" ? .json(400, "{\"error\":\"invalid_grant\"}") : .json(401, "{}")
		}

		await viewModel.refresh()
		await download.value

		XCTAssertTrue(expired, "precondition: the rejected refresh signs the user out")
		XCTAssertEqual(
			prefetcher.events, ["prefetch /queue/a1/view"],
			"the signed-out account's session is never injected for another article"
		)
		XCTAssertEqual(viewModel.offlineDownload, nil)
	}

	func testTheOfflineDownloadMintsItsSessionThroughTheAdvertisedAction() async throws {
		let createSession = #"{ "name": "create-session", "href": "/custom/session", "method": "POST" }"#
		StubURLProtocol.setHandler(offlineDownloadHandler(actionsJSON: Fixtures.collectionActions + "," + createSession))
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()

		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [FakeReaderPrefetcher()]))
		await task.value

		XCTAssertEqual(StubURLProtocol.records(path: "/custom/session").count, 1)
		XCTAssertEqual(StubURLProtocol.records(path: "/auth/session").count, 0)
	}

	func testTheOfflineDownloadStoresTheExactURLTheReaderLaterOpens() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let prefetcher = FakeReaderPrefetcher()
		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [prefetcher]))
		await task.value

		viewModel.openReader(for: try XCTUnwrap(viewModel.articles.first))

		let opened = try XCTUnwrap(viewModel.readerPresentation?.readerURL)
		XCTAssertEqual(opened.absoluteString, "\(AppConfig.serverBaseURL)/queue/a1/view?platform=ios")
		XCTAssertEqual(
			prefetcher.prefetched.first?.request.url, opened,
			"WebKit keys its stored copy by URL, so the download must store the URL the reader opens"
		)
	}

	func testAnOfflineLaunchAfterAFirstLaunchThroughTheEntryPointShowsThatList() async {
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/" { return .redirect(to: "/queue") }
			return .json(200, Fixtures.collection(
				entitiesJSON: [Fixtures.article(id: "a1")],
				tabsJSON: Fixtures.tabs(current: "unread"),
				readlistsJSON: Fixtures.readlists(current: "/queue")
			))
		}
		let defaults = TestSupport.ephemeralDefaults()
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		let first = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, offlineContainer: container)
		await first.loadIfNeeded()
		XCTAssertEqual(LastViewedReadlist(defaults: defaults).landingTabHref, "/queue?status=unread")

		StubURLProtocol.reset()
		StubURLProtocol.setHandler { _, _ in throw URLError(.cannotConnectToHost) }
		let relaunched = makeViewModel(store: TestSupport.loggedInStore(), defaults: defaults, offlineContainer: container)
		await relaunched.loadIfNeeded()

		XCTAssertEqual(
			relaunched.articles.map(\.id), ["a1"],
			"a first launch read the list through the entry point, and the next launch offline opens on the tab it landed"
		)
		XCTAssertEqual(relaunched.errorText, OfflineReading.bannerText)
		XCTAssertTrue(relaunched.isOffline)
	}

	func testTheOfflineDownloadKeepsTheAppRunningInTheBackgroundUntilItEnds() async throws {
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let backgroundTime = FakeBackgroundTime()
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), backgroundTime: backgroundTime)
		await viewModel.refresh()

		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [FakeReaderPrefetcher()]))
		XCTAssertEqual(backgroundTime.events, ["begin"], "a short trip to the background does not stop the run mid-article")
		await task.value

		XCTAssertEqual(backgroundTime.events, ["begin", "end"])
	}

	func testAnIncompleteRunIsOfferedToContinueUntilDismissed() async throws {
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		OfflineDownloadManifest(container: container).record(run: OfflineDownloadRun(total: 1296, completed: 312))
		StubURLProtocol.setHandler(offlineDownloadHandler())
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), offlineContainer: container)
		await viewModel.refresh()
		XCTAssertEqual(
			viewModel.offlineDownloadResume, OfflineDownloadRun(total: 1296, completed: 312),
			"a launch after a run stopped part-way shows how far it got"
		)
		var published: [OfflineDownloadProgress?] = []
		let subscription = viewModel.$offlineDownload.sink { published.append($0) }

		let prefetcher = FakeReaderPrefetcher()
		let inFlight = holdingTheFirstArticle(prefetcher)
		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [prefetcher]))
		XCTAssertEqual(published.last, offlineProgress(0, of: 1296, failed: 0), "the count shows the moment Continue is pressed")
		XCTAssertNil(viewModel.offlineDownloadResume, "the running download replaces the offer to continue")
		await fulfillment(of: [inFlight], timeout: 5)
		while viewModel.offlineDownload?.total != 2 { await Task.yield() }
		viewModel.cancelOfflineDownload()
		await task.value
		subscription.cancel()

		XCTAssertEqual(viewModel.offlineDownloadResume, OfflineDownloadRun(total: 2, completed: 0))
		viewModel.dismissOfflineDownloadResume()
		XCTAssertNil(viewModel.offlineDownloadResume)
		XCTAssertNil(OfflineDownloadManifest(container: container).run)
	}

	func testARowIsAvailableOfflineOnceItsCurrentVersionWasDownloaded() async throws {
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/auth/session":
				return StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "hutch_sid=sess-offline; Path=/; HttpOnly"])
			default:
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1", contentVersion: "v1")],
					tabsJSON: Fixtures.tabs(current: "unread")
				))
			}
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let row = try XCTUnwrap(viewModel.articles.first)
		XCTAssertFalse(viewModel.isAvailableOffline(row))
		var changes = 0
		let subscription = viewModel.objectWillChange.sink { changes += 1 }

		let task = try XCTUnwrap(viewModel.downloadUnreadOffline(with: [FakeReaderPrefetcher()]))
		await task.value
		subscription.cancel()

		XCTAssertTrue(viewModel.isAvailableOffline(row), "the downloaded row shows the Offline badge")
		XCTAssertGreaterThan(changes, 0, "the list redraws as the manifest records each download")
	}

	private static let countingEstimateJSON = #"{ "kind": "counting", "seconds": 100 }"#

	private func pendingRow(
		id: String = "a1",
		poll: Int = 1,
		afterSeconds: Int = 3,
		title: String = "A Title",
		estimateJSON: String? = countingEstimateJSON
	) -> String {
		Fixtures.article(id: id, title: title, processingJSON: Fixtures.processing(
			estimateJSON: estimateJSON, href: "/queue/\(id)/card?poll=\(poll)", afterSeconds: afterSeconds
		))
	}

	private func polledPending(
		id: String = "a1",
		poll: Int,
		afterSeconds: Int = 3,
		estimateJSON: String? = countingEstimateJSON
	) -> StubURLProtocol.Stub {
		.json(200, Fixtures.polledArticle(id: id, processingJSON: Fixtures.processing(
			estimateJSON: estimateJSON, href: "/queue/\(id)/card?poll=\(poll)", afterSeconds: afterSeconds
		)))
	}

	private func serve(
		rows: [String],
		polls: [String: StubURLProtocol.Stub],
		extraLinks: String = ""
	) {
		StubURLProtocol.setHandler { request, _ in
			guard let url = request.url, url.path.hasSuffix("/card") else {
				return .json(200, Fixtures.collection(entitiesJSON: rows, extraLinks: extraLinks))
			}
			return polls["\(url.path)?\(url.query ?? "")"] ?? .json(404, "{}")
		}
	}

	private var pollsRequested: [String] {
		StubURLProtocol.records.compactMap { record in
			guard let url = record.request.url, url.path.hasSuffix("/card") else { return nil }
			return "\(url.path)?\(url.query ?? "")"
		}
	}

	func testAPendingRowIsReplacedByItsPolledRepresentation() async {
		serve(rows: [pendingRow()], polls: ["/queue/a1/card?poll=1": .json(200, Fixtures.polledArticle(title: "Finished"))])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(viewModel.articles.map(\.title), ["Finished"])
		XCTAssertNil(viewModel.articles.first?.processing)
	}

	func testEachRoundWaitsTheSecondsTheServerAdvertised() async {
		serve(rows: [pendingRow(afterSeconds: 5)], polls: [
			"/queue/a1/card?poll=1": polledPending(poll: 2, afterSeconds: 7),
			"/queue/a1/card?poll=2": .json(200, Fixtures.polledArticle()),
		])
		let pause = FakeRefreshPause(.immediate)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(pause.durations, [5, 7])
	}

	func testARoundWaitsTheSmallestSecondsAcrossItsRows() async {
		serve(rows: [pendingRow(id: "a1", afterSeconds: 5), pendingRow(id: "a2", afterSeconds: 2)], polls: [
			"/queue/a1/card?poll=1": .json(200, Fixtures.polledArticle(id: "a1")),
			"/queue/a2/card?poll=1": .json(200, Fixtures.polledArticle(id: "a2")),
		])
		let pause = FakeRefreshPause(.immediate)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(pause.durations, [2])
	}

	func testATerminalPollEndsTheLoop() async {
		serve(rows: [pendingRow()], polls: ["/queue/a1/card?poll=1": .json(200, Fixtures.polledArticle())])
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(pollsRequested, ["/queue/a1/card?poll=1"])
	}

	func testARowWithoutProcessingIsNeverPolled() async {
		serve(rows: [Fixtures.article(id: "a1")], polls: [:])
		let pause = FakeRefreshPause(.immediate)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(pollsRequested, [])
		XCTAssertEqual(pause.durations, [])
	}

	func testAFailedPollKeepsTheRowAndStopsPollingItWhileItsSiblingContinues() async {
		serve(rows: [pendingRow(id: "a1"), pendingRow(id: "a2")], polls: [
			"/queue/a1/card?poll=1": .json(500, "{}"),
			"/queue/a2/card?poll=1": polledPending(id: "a2", poll: 2),
			"/queue/a2/card?poll=2": .json(200, Fixtures.polledArticle(id: "a2", title: "Finished")),
		])
		var failures: [String] = []
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), reportProcessingRefreshFailure: { failures.append($0) })

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(pollsRequested.filter { $0.contains("a1") }, ["/queue/a1/card?poll=1"])
		XCTAssertEqual(pollsRequested.filter { $0.contains("a2") }, ["/queue/a2/card?poll=1", "/queue/a2/card?poll=2"])
		XCTAssertEqual(viewModel.articles.first?.refreshHref, "/queue/a1/card?poll=1")
		XCTAssertEqual(viewModel.articles.last?.title, "Finished")
		XCTAssertEqual(failures, ["server"], "the report names the failure's case and carries no status, href or copy")
		XCTAssertNil(viewModel.errorText)
		XCTAssertFalse(viewModel.isOffline)
	}

	func testATransportFailureOnAPollIsReportedWithoutItsURLAndRaisesNoBanner() async {
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path.hasSuffix("/card") == true { throw URLError(.timedOut) }
			return .json(200, Fixtures.collection(entitiesJSON: [self.pendingRow()]))
		}
		var failures: [String] = []
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), reportProcessingRefreshFailure: { failures.append($0) })

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(failures.count, 1)
		XCTAssertFalse(failures.joined().contains("card"), "a report never names the href")
		XCTAssertNil(viewModel.errorText)
		XCTAssertFalse(viewModel.isOffline)
	}

	func testAPollAnsweringAnotherArticleIsIgnoredAndNotPolledAgain() async {
		serve(rows: [pendingRow()], polls: ["/queue/a1/card?poll=1": .json(200, Fixtures.polledArticle(id: "other"))])
		var failures: [String] = []
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), reportProcessingRefreshFailure: { failures.append($0) })

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(viewModel.articles.map(\.id), ["a1"])
		XCTAssertEqual(pollsRequested, ["/queue/a1/card?poll=1"])
		XCTAssertEqual(failures, [])
	}

	func testGoingToTheBackgroundCancelsTheLoopBeforeItsNextRequest() async {
		serve(rows: [pendingRow()], polls: [:])
		let pause = FakeRefreshPause(.held)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)
		await viewModel.refresh()
		await pause.waitForPauses(1)

		viewModel.handleBackground()
		pause.release()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(pollsRequested, [])
	}

	func testAListAdoptedInTheBackgroundStartsNoLoop() async {
		serve(rows: [pendingRow()], polls: [:])
		let pause = FakeRefreshPause(.immediate)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)

		viewModel.handleBackground()
		await viewModel.refresh()

		XCTAssertNil(viewModel.processingRefresh)
		XCTAssertEqual(pause.durations, [])
	}

	func testReturningToTheForegroundRestartsFromTheRowsCurrentHref() async {
		let next = #", { "rel": ["next"], "href": "/queue?page=2" }"#
		serve(rows: [pendingRow()], polls: [
			"/queue/a1/card?poll=1": polledPending(poll: 2),
			"/queue/a1/card?poll=2": .json(200, Fixtures.polledArticle(title: "Finished")),
		], extraLinks: next)
		let pause = FakeRefreshPause(.held)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)
		await viewModel.refresh()
		await viewModel.loadMore()
		await pause.waitForPauses(2)
		pause.release()
		await pause.waitForPauses(3)
		viewModel.handleBackground()
		pause.release()
		await viewModel.processingRefresh?.value
		XCTAssertEqual(pollsRequested, ["/queue/a1/card?poll=1"], "precondition: the row advanced to poll=2 before leaving")
		let listReads = StubURLProtocol.records.count - pollsRequested.count

		await viewModel.handleForeground()
		await pause.waitForPauses(4)
		pause.release()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(pollsRequested, ["/queue/a1/card?poll=1", "/queue/a1/card?poll=2"])
		XCTAssertEqual(StubURLProtocol.records.count - pollsRequested.count, listReads, "a deep-scrolled return stays free of list reads")
		XCTAssertEqual(viewModel.articles.map(\.title), ["Finished"])
	}

	func testANewerAdoptionIsNotClobberedByAnInFlightPoll() async {
		let gate = DispatchSemaphore(value: 0)
		defer { gate.signal() }
		let polled = expectation(description: "the poll reached the server")
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path.hasSuffix("/card") == true {
				polled.fulfill()
				return StubURLProtocol.Stub.json(200, Fixtures.polledArticle(title: "Stale")).held(until: gate)
			}
			return .json(200, Fixtures.collection(entitiesJSON: [self.pendingRow()]))
		}
		let pause = FakeRefreshPause(.immediate)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)
		await viewModel.refresh()
		let inFlight = viewModel.processingRefresh
		await fulfillment(of: [polled], timeout: 2)

		pause.mode = .held
		StubURLProtocol.setHandler { _, _ in
			.json(200, Fixtures.collection(entitiesJSON: [self.pendingRow(poll: 5, title: "Newer")]))
		}
		await viewModel.refresh()
		gate.signal()
		await inFlight?.value

		XCTAssertEqual(viewModel.articles.map(\.title), ["Newer"])
		XCTAssertEqual(viewModel.articles.first?.refreshHref, "/queue/a1/card?poll=5")
		viewModel.handleBackground()
		pause.release()
		await viewModel.processingRefresh?.value
	}

	func testSwitchingTabsDropsAnInFlightPoll() async {
		let gate = DispatchSemaphore(value: 0)
		defer { gate.signal() }
		let polled = expectation(description: "the poll reached the server")
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path.hasSuffix("/card") == true {
				polled.fulfill()
				return StubURLProtocol.Stub.json(200, Fixtures.polledArticle(title: "Stale")).held(until: gate)
			}
			return .json(200, Fixtures.collection(entitiesJSON: [self.pendingRow()]))
		}
		let viewModel = makeViewModel(store: TestSupport.loggedInStore())
		await viewModel.refresh()
		let inFlight = viewModel.processingRefresh
		await fulfillment(of: [polled], timeout: 2)

		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "other")])) }
		await viewModel.select(tabHref: "/queue?status=read")
		gate.signal()
		await inFlight?.value

		XCTAssertEqual(viewModel.articles.map(\.id), ["other"])
	}

	func testAnUnauthorizedPollSignsOutAndEndsTheLoop() async {
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/oauth/token": return .json(400, "{\"error\":\"invalid_grant\"}")
			case "/queue/a1/card": return .json(401, "{}")
			default: return .json(200, Fixtures.collection(entitiesJSON: [self.pendingRow()]))
			}
		}
		var expired = 0
		var failures: [String] = []
		let viewModel = makeViewModel(
			store: TestSupport.loggedInStore(),
			reportProcessingRefreshFailure: { failures.append($0) },
			onSessionExpired: { expired += 1 }
		)

		await viewModel.refresh()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(expired, 1)
		XCTAssertEqual(pollsRequested.count, 1)
		XCTAssertEqual(failures, [], "a dead session is the session path, not a row failure")
	}

	func testAPollAfterTheTokensAreGoneSignsOutAndEndsTheLoop() async {
		serve(rows: [pendingRow()], polls: [:])
		let store = TestSupport.loggedInStore()
		let pause = FakeRefreshPause(.held)
		var expired = 0
		let viewModel = makeViewModel(store: store, pause: pause, onSessionExpired: { expired += 1 })
		await viewModel.refresh()
		await pause.waitForPauses(1)

		store.clear()
		pause.release()
		await viewModel.processingRefresh?.value

		XCTAssertEqual(expired, 1)
		XCTAssertEqual(pollsRequested, [])
	}

	func testAStoredCopyIsNotPolled() async {
		var online = true
		StubURLProtocol.setHandler { _, _ in
			guard online else { throw URLError(.notConnectedToInternet) }
			return .json(200, Fixtures.collection(entitiesJSON: [self.pendingRow()]))
		}
		let pause = FakeRefreshPause(.held)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)
		await viewModel.refresh()
		await pause.waitForPauses(1)

		online = false
		await viewModel.refresh()
		pause.release()
		await viewModel.processingRefresh?.value

		XCTAssertTrue(viewModel.isOffline)
		XCTAssertNotNil(viewModel.articles.first?.processing, "precondition: the stored copy holds the pending row")
		XCTAssertEqual(pause.durations.count, 1, "the stored copy started no second round")
		XCTAssertEqual(pollsRequested, [])
	}

	func testEveryAdoptionAndAddedRowStampsTheReceipt() async {
		let next = #", { "rel": ["next"], "href": "/queue?page=2" }"#
		var clock = Date(timeIntervalSince1970: 100)
		var rows = [pendingRow(id: "a1"), Fixtures.article(id: "settled")]
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: rows, extraLinks: next)) }
		let pause = FakeRefreshPause(.held)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), now: { clock }, pause: pause)

		await viewModel.refresh()
		XCTAssertEqual(viewModel.processingReceivedAt, ["a1": Date(timeIntervalSince1970: 100)])

		clock = Date(timeIntervalSince1970: 200)
		await viewModel.refresh()
		XCTAssertEqual(viewModel.processingReceivedAt, ["a1": Date(timeIntervalSince1970: 200)])

		clock = Date(timeIntervalSince1970: 300)
		rows = [pendingRow(id: "a1"), pendingRow(id: "a2")]
		await viewModel.loadMore()
		XCTAssertEqual(viewModel.processingReceivedAt, [
			"a1": Date(timeIntervalSince1970: 200),
			"a2": Date(timeIntervalSince1970: 300),
		], "a paginated page stamps only the rows it added")

		viewModel.handleBackground()
		pause.release()
		await viewModel.processingRefresh?.value
	}

	func testAPolledRepresentationRestampsItsRow() async {
		var clock = Date(timeIntervalSince1970: 100)
		serve(rows: [pendingRow()], polls: ["/queue/a1/card?poll=1": polledPending(poll: 2)])
		let pause = FakeRefreshPause(.held)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), now: { clock }, pause: pause)
		await viewModel.refresh()
		await pause.waitForPauses(1)

		clock = Date(timeIntervalSince1970: 200)
		pause.release()
		await pause.waitForPauses(2)

		XCTAssertEqual(viewModel.articles.first?.refreshHref, "/queue/a1/card?poll=2")
		XCTAssertEqual(viewModel.processingReceivedAt["a1"], Date(timeIntervalSince1970: 200))
		viewModel.handleBackground()
		pause.release()
		await viewModel.processingRefresh?.value
	}

	func testAPolledRowStillProcessingWithoutAnEstimateKeepsTheCountItWasShowing() async {
		var clock = Date(timeIntervalSince1970: 100)
		serve(rows: [pendingRow()], polls: ["/queue/a1/card?poll=1": polledPending(poll: 2, estimateJSON: nil)])
		let pause = FakeRefreshPause(.held)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), now: { clock }, pause: pause)
		await viewModel.refresh()
		await pause.waitForPauses(1)

		clock = Date(timeIntervalSince1970: 200)
		pause.release()
		await pause.waitForPauses(2)

		let row = viewModel.articles.first
		XCTAssertEqual(row?.refreshHref, "/queue/a1/card?poll=2", "the answer itself is adopted")
		XCTAssertEqual(row?.processing?.estimate, .counting(seconds: 100))
		XCTAssertEqual(viewModel.processingReceivedAt["a1"], Date(timeIntervalSince1970: 100))
		let presentation = ArticleRowPresentation(
			isRead: false,
			readTimeLabel: nil,
			savedAt: nil,
			now: Date(timeIntervalSince1970: 110),
			locale: Locale(identifier: "en_US"),
			isAvailableOffline: false,
			processing: row?.processing,
			processingReceivedAt: viewModel.processingReceivedAt["a1"]
		)
		XCTAssertEqual(presentation.estimateText(now: Date(timeIntervalSince1970: 110)), "~90 s left")
		viewModel.handleBackground()
		pause.release()
		await viewModel.processingRefresh?.value
	}

	func testARefreshStillProcessingWithoutAnEstimateKeepsTheCountItWasShowing() async {
		var clock = Date(timeIntervalSince1970: 100)
		var rows = [pendingRow()]
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: rows)) }
		let pause = FakeRefreshPause(.held)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), now: { clock }, pause: pause)
		await viewModel.refresh()

		clock = Date(timeIntervalSince1970: 200)
		rows = [pendingRow(poll: 4, estimateJSON: nil)]
		await viewModel.refresh()

		XCTAssertEqual(viewModel.articles.first?.refreshHref, "/queue/a1/card?poll=4")
		XCTAssertEqual(viewModel.articles.first?.processing?.estimate, .counting(seconds: 100))
		XCTAssertEqual(viewModel.processingReceivedAt["a1"], Date(timeIntervalSince1970: 100))
		viewModel.handleBackground()
		pause.release()
		await viewModel.processingRefresh?.value
	}

	func testARowThatNeverHadAnEstimateIsNotStamped() async {
		StubURLProtocol.setHandler { _, _ in
			.json(200, Fixtures.collection(entitiesJSON: [self.pendingRow(estimateJSON: nil)]))
		}
		let pause = FakeRefreshPause(.held)
		let viewModel = makeViewModel(store: TestSupport.loggedInStore(), pause: pause)

		await viewModel.refresh()

		XCTAssertEqual(viewModel.articles.first?.processing?.label, "Processing", "precondition: the row is processing")
		XCTAssertEqual(viewModel.processingReceivedAt, [:])
		viewModel.handleBackground()
		pause.release()
		await viewModel.processingRefresh?.value
	}
}

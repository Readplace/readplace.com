import XCTest
@testable import Readplace

extension ReadplaceAPITests {
	func testDelayed401RetriesWithCredentialsAnotherRequestRefreshed() async throws {
		let store = TestSupport.loggedInStore(access: "old", refresh: "old-r")
		let oauth = OAuthService(endpoints: AppConfig.serverEndpoints, store: store,
			nativeUserAgent: TestSupport.nativeUserAgent, sessionConfiguration: TestSupport.stubbedConfiguration())
		let api = ReadplaceAPI(baseURL: AppConfig.serverBaseURL, oauth: oauth,
			nativeUserAgent: TestSupport.nativeUserAgent, sessionConfiguration: TestSupport.stubbedConfiguration(), readStorefront: { nil })
		let delayedStarted = expectation(description: "delayed request sent its original credentials")
		let gate = DispatchSemaphore(value: 0)
		defer { gate.signal() }
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/oauth/token" {
				return .json(200, Fixtures.tokenResponse(access: "fresh", refresh: "fresh-r"))
			}
			if request.value(forHTTPHeaderField: "Authorization") == "Bearer old" {
				if request.url?.path == "/delayed" {
					delayedStarted.fulfill()
					return .json(401, "{}").held(until: gate)
				}
				return .json(401, "{}")
			}
			return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "readable")]))
		}
		let delayed = Task { try await api.loadReadlist(path: "/delayed") }
		await fulfillment(of: [delayedStarted], timeout: 2)
		_ = try await api.loadReadlist(path: "/immediate")
		gate.signal()
		let result = try await delayed.value
		XCTAssertEqual(result.articles.map(\.id), ["readable"])
		XCTAssertEqual(StubURLProtocol.records(path: "/oauth/token").count, 1)
		XCTAssertEqual(StubURLProtocol.records(path: "/delayed").map {
			$0.request.value(forHTTPHeaderField: "Authorization")
		}, ["Bearer old", "Bearer fresh"])
	}

	func testSeparateProcessRefreshLoserAdoptsWinnerAndReportsItsExactRecovery() async throws {
		let store = TestSupport.loggedInStore(access: "old", refresh: "old-r")
		func api(process: String) -> ReadplaceAPI {
			ReadplaceAPI(baseURL: AppConfig.serverBaseURL,
				oauth: OAuthService(endpoints: AppConfig.serverEndpoints, store: store, nativeUserAgent: process,
					sessionConfiguration: TestSupport.stubbedConfiguration()),
				nativeUserAgent: process, sessionConfiguration: TestSupport.stubbedConfiguration(), readStorefront: { nil })
		}
		let app = api(process: "app")
		let share = api(process: "share")
		let loserStarted = expectation(description: "app refresh reached the server")
		let gate = DispatchSemaphore(value: 0)
		defer { gate.signal() }
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/oauth/token" {
				if request.value(forHTTPHeaderField: "User-Agent") == "app" {
					loserStarted.fulfill()
					return StubURLProtocol.Stub(status: 400,
						headers: ["X-Readplace-Refresh-Attempt": "exact-refusal-proof"],
						body: Data("{\"error\":\"invalid_grant\"}".utf8)).held(until: gate)
				}
				return .json(200, Fixtures.tokenResponse(access: "winner", refresh: "winner-r"))
			}
			if request.value(forHTTPHeaderField: "Authorization") == "Bearer old" { return .json(401, "{}") }
			return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "readable")]))
		}
		let loser = Task { try await app.loadReadlist(path: "/app-retry") }
		await fulfillment(of: [loserStarted], timeout: 2)
		_ = try await share.loadReadlist(path: "/share-retry")
		gate.signal()
		let recovered = try await loser.value
		XCTAssertEqual(recovered.articles.map(\.id), ["readable"])
		XCTAssertEqual(store.tokens, OAuthTokens(accessToken: AccessToken(raw: "winner"), refreshToken: RefreshToken(raw: "winner-r")))
		let retry = try XCTUnwrap(StubURLProtocol.records(path: "/app-retry").last)
		XCTAssertEqual(retry.request.value(forHTTPHeaderField: "Authorization"), "Bearer winner")
		XCTAssertEqual(retry.request.value(forHTTPHeaderField: "X-Readplace-Refresh-Recovery"), "exact-refusal-proof")
		_ = try await app.loadReadlist(path: "/later")
		let later = try XCTUnwrap(StubURLProtocol.records(path: "/later").first)
		XCTAssertEqual(later.request.value(forHTTPHeaderField: "X-Readplace-Refresh-Recovery"), nil)
		XCTAssertEqual(StubURLProtocol.records(path: "/oauth/token").count, 2)
	}
}

final class ReadplaceAPITests: XCTestCase {
	override func setUp() {
		super.setUp()
		StubURLProtocol.reset()
	}

	func testLoadArticleSendsSirenAcceptAndBearerAndIgnoresTheLocalCache() async throws {
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.polledArticle(id: "a1", title: "Polled")) }

		let article = try await makeAPI(store: TestSupport.loggedInStore(access: "token"))
			.loadArticle(href: "/queue/a1/card?poll=2&status=unread")

		XCTAssertEqual(article.id, "a1")
		XCTAssertEqual(article.title, "Polled")
		let request = try XCTUnwrap(StubURLProtocol.records.first?.request)
		XCTAssertEqual(request.httpMethod, "GET")
		XCTAssertEqual(request.url?.path, "/queue/a1/card")
		XCTAssertEqual(request.url?.query, "poll=2&status=unread")
		XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "application/vnd.siren+json")
		XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer token")
		XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
	}

	func testLoadArticleRejectsANonSirenContentType() async {
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(status: 200, headers: ["Content-Type": "text/html"], body: Data("<article></article>".utf8))
		}

		do {
			_ = try await makeAPI(store: TestSupport.loggedInStore()).loadArticle(href: "/queue/a1/card?poll=1")
			XCTFail("Expected unsupportedMediaType")
		} catch APIError.unsupportedMediaType(let contentType) {
			XCTAssertEqual(contentType, "text/html")
		} catch {
			XCTFail("Expected unsupportedMediaType, got \(error)")
		}
	}

	func testLoadArticleRefreshesOnceOn401() async throws {
		let store = TestSupport.loggedInStore(access: "stale", refresh: "r1")
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/oauth/token" { return .json(200, Fixtures.tokenResponse(access: "fresh", refresh: "r2")) }
			guard request.value(forHTTPHeaderField: "Authorization") == "Bearer fresh" else { return .json(401, "{}") }
			return .json(200, Fixtures.polledArticle())
		}

		let article = try await makeAPI(store: store).loadArticle(href: "/queue/a1/card?poll=1")

		XCTAssertEqual(article.id, "a1")
		XCTAssertEqual(StubURLProtocol.records(path: "/oauth/token").count, 1)
		XCTAssertEqual(StubURLProtocol.records(path: "/queue/a1/card").count, 2)
	}

	func testLoadArticleSurfacesUnauthorizedWhenTheRefreshFails() async {
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/oauth/token" ? .json(400, "{\"error\":\"invalid_grant\"}") : .json(401, "{}")
		}

		do {
			_ = try await makeAPI(store: TestSupport.loggedInStore()).loadArticle(href: "/queue/a1/card?poll=1")
			XCTFail("Expected unauthorized")
		} catch APIError.unauthorized {
			XCTAssertEqual(StubURLProtocol.records(path: "/queue/a1/card").count, 1)
		} catch {
			XCTFail("Expected unauthorized, got \(error)")
		}
	}

	func testLoadArticleSurfacesAServerError() async {
		StubURLProtocol.setHandler { _, _ in .json(500, "{}") }

		do {
			_ = try await makeAPI(store: TestSupport.loggedInStore()).loadArticle(href: "/queue/a1/card?poll=1")
			XCTFail("Expected a server error")
		} catch APIError.server(let status, _, _) {
			XCTAssertEqual(status, 500)
		} catch {
			XCTFail("Expected a server error, got \(error)")
		}
	}

	func testLoadArticleTreatsAnEntityWithoutPropertiesAsUndecodable() async {
		StubURLProtocol.setHandler { _, _ in .json(200, "{ \"class\": [\"article\"] }") }

		do {
			_ = try await makeAPI(store: TestSupport.loggedInStore()).loadArticle(href: "/queue/a1/card?poll=1")
			XCTFail("Expected decoding")
		} catch APIError.decoding {
		} catch {
			XCTFail("Expected decoding, got \(error)")
		}
	}

	private func makeAPI(store: TokenStore) -> ReadplaceAPI {
		ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: store, nativeUserAgent: TestSupport.nativeUserAgent,
			sessionConfiguration: TestSupport.stubbedConfiguration()
		)
	}

	private func saveArticleAction() -> SirenAction {
		SirenAction(name: "save-article", href: "/queue", method: "POST", title: nil, type: "application/json", fields: nil)
	}

	private func saveContentAction() -> SirenAction {
		SirenAction(
			name: "save-content",
			href: "/queue/save-content",
			method: "POST",
			title: nil,
			type: "multipart/form-data",
			fields: nil
		)
	}

	private func updateStatusAction(id: String = "a1", statusValue: String? = "read") -> SirenAction {
		SirenAction(
			name: "update-status",
			href: "/queue/\(id)/status",
			method: "POST",
			title: nil,
			type: "application/x-www-form-urlencoded",
			fields: [SirenField(name: "status", type: "text", value: statusValue)]
		)
	}

	// MARK: - Listing

	func testRediscoverReadlistBypassesTheCacheOnTheEntryPoint() async throws {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/" ? .json(200, Fixtures.collection(entitiesJSON: [])) : .json(404, "{}")
		}
		let api = makeAPI(store: store)

		_ = try await api.discoverReadlist()
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.useProtocolCachePolicy],
			"an ordinary discovery read lets the server-declared cache lifetime answer"
		)

		StubURLProtocol.reset()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/" ? .json(200, Fixtures.collection(entitiesJSON: [])) : .json(404, "{}")
		}
		_ = try await api.rediscoverReadlist()
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.url?.path }, ["/"],
			"a re-discovery starts from the entry point"
		)
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadIgnoringLocalCacheData],
			"and bypasses the cache, so a moved href is never re-read from the stale copy"
		)
	}

	func testLoadReadlistAsksTheOriginOnTheEntryPoint() async throws {
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/" ? .json(200, Fixtures.collection(entitiesJSON: [])) : .json(404, "{}")
		}

		let page = try await makeAPI(store: TestSupport.loggedInStore()).loadReadlist()

		XCTAssertEqual(StubURLProtocol.records.map { $0.request.url?.path }, ["/"])
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadRevalidatingCacheData],
			"a list read always asks the origin, so a copy kept for offline never stands in for a reachable server"
		)
		XCTAssertEqual(page.isStoredCopy, false)
		XCTAssertEqual(
			page.sirenBody, Data(Fixtures.collection(entitiesJSON: []).utf8),
			"the page carries the body it was read from, so the list can keep it for offline"
		)
	}

	func testPrefetchReadlistSaysTheListReadIsAPrefetch() async throws {
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: [])) }

		_ = try await makeAPI(store: TestSupport.loggedInStore()).prefetchReadlist(path: "/queue?status=unread&page=3")

		XCTAssertEqual(StubURLProtocol.records.map { $0.request.url?.query }, ["status=unread&page=3"])
		XCTAssertEqual(StubURLProtocol.records.map { $0.request.value(forHTTPHeaderField: "Sec-Purpose") }, ["prefetch"])
		XCTAssertEqual(StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadRevalidatingCacheData])
		XCTAssertEqual(StubURLProtocol.records.map { $0.request.timeoutInterval }, [10.0])
	}

	func testLoadReadlistDoesNotSayTheListReadIsAPrefetch() async throws {
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: [])) }

		_ = try await makeAPI(store: TestSupport.loggedInStore()).loadReadlist(path: "/queue?status=unread&page=2")

		XCTAssertEqual(StubURLProtocol.records.map { $0.request.value(forHTTPHeaderField: "Sec-Purpose") }, [nil])
	}

	func testEveryLegOfAListReadGivesUpAfterTenSilentSeconds() async throws {
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/oauth/token" { return .json(200, Fixtures.tokenResponse(access: "fresh", refresh: "fresh-r")) }
			if request.value(forHTTPHeaderField: "Authorization") == "Bearer access-1" { return .json(401, "{}") }
			return .json(200, Fixtures.collection(entitiesJSON: []))
		}

		_ = try await makeAPI(store: TestSupport.loggedInStore()).loadReadlist(path: "/queue?status=unread")

		XCTAssertEqual(
			StubURLProtocol.records.map { "\($0.request.url?.path ?? "") \($0.request.timeoutInterval)" },
			["/queue 10.0", "/oauth/token 10.0", "/queue 10.0"],
			"a list read stalled on a flaky connection falls back to the stored list after ten silent seconds, not a minute"
		)
	}


	func testRediscoverReadlistAtAPathRereadsThatCollectionAloneBypassingTheCache() async throws {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/queue"
				? .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "w1")]))
				: .json(404, "{}")
		}

		let page = try await makeAPI(store: store).rediscoverReadlist(path: "/queue?queue=work")

		XCTAssertEqual(page.articles.map(\.id), ["w1"])
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.url?.absoluteString },
			["\(AppConfig.serverBaseURL)/queue?queue=work"],
			"the addressed collection is re-read on its own href — no hop back through the entry point"
		)
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadIgnoringLocalCacheData],
			"and it bypasses the cache, so a save through it never reads the copy cached before the save"
		)
	}

	func testFollowingAStoredHrefBypassesTheCacheAndGivesUpAfterTenSilentSeconds() async throws {
		StubURLProtocol.setHandler { request, _ in
			(request.url?.query ?? "").contains("queue=work")
				? .redirect(to: "/queue?readlist=work")
				: .json(200, Fixtures.collection(entitiesJSON: []))
		}

		_ = try await makeAPI(store: TestSupport.loggedInStore()).followReadlist(path: "/queue?queue=work")

		XCTAssertEqual(
			StubURLProtocol.records.map { "\($0.request.url?.query ?? "") \($0.request.timeoutInterval)" },
			["queue=work 10.0", "readlist=work 10.0"],
			"a follow nothing waits on is still bounded, so a stalled one never holds the next reconciliation back"
		)
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadIgnoringLocalCacheData, .reloadIgnoringLocalCacheData],
			"and it asks the origin, so a cached copy never answers where the href now lands"
		)
	}

	func testAListReadCarriesEveryHrefItWasRedirectedThrough() async throws {
		StubURLProtocol.setHandler { request, _ in
			(request.url?.query ?? "").contains("queue=work")
				? .redirect(to: "/queue?readlist=work")
				: .json(200, Fixtures.collection(entitiesJSON: []))
		}

		let page = try await makeAPI(store: TestSupport.loggedInStore()).rediscoverReadlist(path: "/queue?queue=work")

		XCTAssertEqual(
			page.redirectChain,
			[
				"\(AppConfig.serverBaseURL)/queue?queue=work",
				"\(AppConfig.serverBaseURL)/queue?readlist=work",
				"\(AppConfig.serverBaseURL)/queue?readlist=work",
			],
			"the page names the href it was asked for, each hop it followed, and where it landed"
		)
	}

	func testAnUnredirectedListReadLandsWhereItWasAsked() async throws {
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: [])) }

		let page = try await makeAPI(store: TestSupport.loggedInStore()).rediscoverReadlist(path: "/queue?readlist=work")

		XCTAssertEqual(
			page.redirectChain,
			["\(AppConfig.serverBaseURL)/queue?readlist=work", "\(AppConfig.serverBaseURL)/queue?readlist=work"]
		)
	}

	func testLoadReadlistFollowsARedirectAndPreservesAuthHeader() async throws {
		let store = TestSupport.loggedInStore(access: "access-1")
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1"), Fixtures.article(id: "a2")], total: 2))
			default:
				return .json(404, "{}")
			}
		}

		let page = try await makeAPI(store: store).loadReadlist()

		XCTAssertEqual(page.articles.map(\.id), ["a1", "a2"])
		let readlistRequest = try XCTUnwrap(StubURLProtocol.records(path: "/queue").first?.request)
		XCTAssertEqual(readlistRequest.value(forHTTPHeaderField: "Authorization"), "Bearer access-1")
		XCTAssertEqual(readlistRequest.value(forHTTPHeaderField: "Accept"), "application/vnd.siren+json")
		XCTAssertEqual(
			readlistRequest.value(forHTTPHeaderField: "X-Readplace-Client"), "ios",
			"the iOS client header must survive the redirect so the server records onboarding"
		)
		XCTAssertEqual(
			readlistRequest.value(forHTTPHeaderField: AppConfig.saveContinuityHeader), AppConfig.saveContinuityBackground,
			"this build's saves survive the share sheet, so the server must drop the 'don't close this' notice"
		)
	}

	func testLoadReadlistNamesTheLanguageTheAppShows() async throws {
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: [])) }
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: TestSupport.loggedInStore(), nativeUserAgent: TestSupport.nativeUserAgent,
			sessionConfiguration: TestSupport.stubbedConfiguration()
		)

		_ = try await api.loadReadlist(path: "/queue")

		let request = try XCTUnwrap(StubURLProtocol.records(path: "/queue").first?.request)
		XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Language"), AppLanguage.code)
	}

	func testLoadReadlistSendsTheInjectedUserAgentAndKeepsItAcrossARedirect() async throws {
		let store = TestSupport.loggedInStore()
		let injected = "Readplace/build-4242 iOS/99.9"
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/" ? .redirect(to: "/queue") : .json(200, Fixtures.collection(entitiesJSON: []))
		}
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: store, nativeUserAgent: injected,
			sessionConfiguration: TestSupport.stubbedConfiguration()
		)

		_ = try await api.loadReadlist()

		let entryRequest = try XCTUnwrap(StubURLProtocol.records(path: "/").first?.request)
		XCTAssertEqual(
			entryRequest.value(forHTTPHeaderField: "User-Agent"), injected,
			"the wire must carry the agent this client was built with, not CFNetwork's stock string nor one re-read from the bundle"
		)
		let readlistRequest = try XCTUnwrap(StubURLProtocol.records(path: "/queue").first?.request)
		XCTAssertEqual(
			readlistRequest.value(forHTTPHeaderField: "User-Agent"), injected,
			"and it must survive the redirect, so the leg that actually serves the collection still names the build"
		)
	}

	func testLoadReadlistRefreshesOnceAndRetriesOn401() async throws {
		let store = TestSupport.loggedInStore(access: "stale", refresh: "r1")
		var entryAttempts = 0
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				entryAttempts += 1
				if entryAttempts == 1 {
					return .json(401, Fixtures.sirenError(code: "invalid-token", message: "expired"))
				}
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "fresh")]))
			case "/oauth/token":
				return .json(200, Fixtures.tokenResponse(access: "fresh-access", refresh: "r2"))
			default:
				return .json(404, "{}")
			}
		}

		let page = try await makeAPI(store: store).loadReadlist()

		XCTAssertEqual(page.articles.map(\.id), ["fresh"])
		XCTAssertEqual(entryAttempts, 2, "should retry exactly once after a refresh")
		XCTAssertEqual(StubURLProtocol.records(path: "/oauth/token").count, 1, "refresh should happen exactly once")
		XCTAssertEqual(store.tokens?.accessToken.raw, "fresh-access")
		let retried = StubURLProtocol.records(path: "/").last?.request
		XCTAssertEqual(retried?.value(forHTTPHeaderField: "Authorization"), "Bearer fresh-access")
	}

	func testLoadReadlistThrowsUnauthorizedWhenRefreshFailsAndDoesNotLoop() async {
		let store = TestSupport.loggedInStore(access: "stale")
		var entryAttempts = 0
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				entryAttempts += 1
				return .json(401, "{}")
			case "/oauth/token":
				return .json(400, "{\"error\":\"invalid_grant\"}")
			default:
				return .json(404, "{}")
			}
		}

		do {
			_ = try await makeAPI(store: store).loadReadlist()
			XCTFail("Expected unauthorized")
		} catch let error as APIError {
			guard case .unauthorized = error else {
				return XCTFail("Expected .unauthorized, got \(error)")
			}
		} catch {
			XCTFail("Expected APIError.unauthorized, got \(error)")
		}
		XCTAssertEqual(entryAttempts, 1, "must not retry the entry point when refresh fails")
		XCTAssertEqual(StubURLProtocol.records(path: "/oauth/token").count, 1)
	}

	func testLoadReadlistRejectsANonSirenBody() async {
		// The client negotiated Siren with Accept; a 200 carrying a different media
		// type (e.g. a proxy HTML login page) is surfaced as unsupportedMediaType
		// rather than blind-decoded into a generic decode failure.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			default:
				return StubURLProtocol.Stub(
					status: 200,
					headers: ["Content-Type": "text/html"],
					body: Data("<html><body>Sign in</body></html>".utf8)
				)
			}
		}
		do {
			_ = try await makeAPI(store: store).loadReadlist()
			XCTFail("Expected unsupportedMediaType")
		} catch let error as APIError {
			guard case .unsupportedMediaType(let type) = error else {
				return XCTFail("Expected .unsupportedMediaType, got \(error)")
			}
			XCTAssertEqual(type, "text/html")
		} catch {
			XCTFail("Expected APIError.unsupportedMediaType, got \(error)")
		}
	}

	func testLoadReadlistAcceptsSirenWithCharsetParameter() async throws {
		// The negotiated type may arrive with a charset parameter; the essence still
		// matches, so the body parses.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			default:
				return StubURLProtocol.Stub(
					status: 200,
					headers: ["Content-Type": "application/vnd.siren+json; charset=utf-8"],
					body: Data(Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]).utf8)
				)
			}
		}

		let page = try await makeAPI(store: store).loadReadlist()

		XCTAssertEqual(page.articles.map(\.id), ["a1"])
	}

	func testLoadReadlistSurfacesADecodeFailureForAMalformedSirenBody() async {
		// A 200 carrying the negotiated Siren type but a body that fails a root decode
		// (an array where the collection object is expected) is surfaced as the opaque
		// .decoding — the underlying DecodingError is logged, never handed to the caller.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			default:
				return StubURLProtocol.Stub(
					status: 200,
					headers: ["Content-Type": AppConfig.sirenMediaType],
					body: Data("[1,2,3]".utf8)
				)
			}
		}
		do {
			_ = try await makeAPI(store: store).loadReadlist()
			XCTFail("Expected decoding")
		} catch let error as APIError {
			guard case .decoding = error else {
				return XCTFail("Expected .decoding, got \(error)")
			}
		} catch {
			XCTFail("Expected APIError.decoding, got \(error)")
		}
	}

	func testNoTokenThrowsNoTokenError() async {
		let store = TokenStore(defaults: TestSupport.ephemeralDefaults())
		StubURLProtocol.setHandler { _, _ in .json(200, "{}") }
		do {
			_ = try await makeAPI(store: store).loadReadlist()
			XCTFail("Expected noToken")
		} catch let error as APIError {
			guard case .noToken = error else { return XCTFail("Expected .noToken, got \(error)") }
		} catch {
			XCTFail("Expected APIError.noToken, got \(error)")
		}
	}

	// MARK: - Fetching content to upload

	func testFetchExternalContentSendsNoAuthorization() async throws {
		let store = TestSupport.loggedInStore(access: "secret-access")
		let pdfBytes = Data("%PDF-1.7 body".utf8)
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(status: 200, headers: ["Content-Type": "application/pdf"], body: pdfBytes)
		}

		let fetched = await makeAPI(store: store).fetchExternalContent(URL(string: "https://arxiv.org/pdf/1706.03762")!)

		let bytes = try XCTUnwrap(fetched)
		XCTAssertEqual(bytes, pdfBytes)
		let record = try XCTUnwrap(StubURLProtocol.records.first)
		XCTAssertNil(
			record.request.value(forHTTPHeaderField: "Authorization"),
			"the external fetch must never carry the Readplace bearer token"
		)
		XCTAssertNil(
			record.request.value(forHTTPHeaderField: "X-Readplace-Client"),
			"the external fetch must not advertise the Readplace client to a third-party origin"
		)
	}

	func testFetchExternalContentKeepsNothingAmongTheCopiesKeptForTheList() async throws {
		let control = try XCTUnwrap(URL(string: "https://example.com/control.pdf"))
		let paper = try XCTUnwrap(URL(string: "https://example.com/paper.pdf"))
		let configuration = TestSupport.stubbedConfiguration()
		let cache = URLCache(memoryCapacity: 1024 * 1024, diskCapacity: 0)
		configuration.urlCache = cache
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(
				status: 200,
				headers: ["Content-Type": "application/pdf", "Cache-Control": "max-age=3600"],
				body: Data("%PDF-1.7 body".utf8)
			).storable()
		}
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: TestSupport.loggedInStore(), nativeUserAgent: TestSupport.nativeUserAgent,
			sessionConfiguration: configuration
		)
		_ = try await URLSession(configuration: configuration).data(from: control)
		XCTAssertNotNil(
			cache.cachedResponse(for: URLRequest(url: control)),
			"precondition: a session on the app's configuration keeps what it fetches"
		)

		let fetched = await api.fetchExternalContent(paper)

		XCTAssertEqual(fetched, Data("%PDF-1.7 body".utf8))
		XCTAssertNil(
			cache.cachedResponse(for: URLRequest(url: paper)),
			"a third-party file never lands among the copies kept for the reading list"
		)
	}

	func testFetchExternalContentSendsNoNativeUserAgent() async throws {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(status: 200, headers: ["Content-Type": "application/pdf"], body: Data("%PDF-1.7 body".utf8))
		}

		_ = await makeAPI(store: store).fetchExternalContent(URL(string: "https://example.com/paper.pdf")!)

		let record = try XCTUnwrap(StubURLProtocol.records.first)
		let userAgent = record.request.value(forHTTPHeaderField: "User-Agent") ?? ""
		XCTAssertFalse(
			userAgent.contains("build-"),
			"the authed and external sessions share one configuration, so an agent set there would name our app and build to every third-party origin"
		)
	}

	func testFetchExternalContentAbortsWhenStreamedBytesExceedCeiling() async {
		// No Content-Length, so the size is unknown up front: the running total must
		// trip the ceiling mid-stream and degrade to nil rather than buffering the whole
		// oversize body into the share extension's memory budget.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(
				status: 200,
				headers: ["Content-Type": "application/pdf"],
				body: Data(repeating: 0x41, count: 64)
			)
		}
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: store, nativeUserAgent: TestSupport.nativeUserAgent,
			sessionConfiguration: TestSupport.stubbedConfiguration(), maxExternalContentBytes: 16
		)

		let fetched = await api.fetchExternalContent(URL(string: "https://example.com/big.pdf")!)

		XCTAssertNil(fetched, "a body that crosses the ceiling mid-stream must abort to nil")
	}

	func testFetchExternalContentRejectsResponseAnnouncingOversizeLength() async {
		// A response whose declared Content-Length already exceeds the ceiling is refused
		// before the body is read — the cheap early-out that keeps an honestly-sized
		// oversize resource off the wire entirely.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(
				status: 200,
				headers: ["Content-Type": "application/pdf", "Content-Length": "1000000"],
				body: Data("%PDF-".utf8)
			)
		}
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: store, nativeUserAgent: TestSupport.nativeUserAgent,
			sessionConfiguration: TestSupport.stubbedConfiguration(), maxExternalContentBytes: 16
		)

		let fetched = await api.fetchExternalContent(URL(string: "https://example.com/big.pdf")!)

		XCTAssertNil(fetched, "a response announcing an oversize Content-Length must be refused up front")
	}

	func testFetchExternalContentReadsBodyWhenAnnouncedLengthIsWithinCeiling() async throws {
		// An honestly-sized, in-bounds Content-Length passes the announced-length guard
		// and pre-sizes the buffer, then the body is read in full — the known-length
		// happy path the oversize and no-Content-Length tests never reach.
		let store = TestSupport.loggedInStore()
		let body = Data("%PDF-1.7 within ceiling".utf8)
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(
				status: 200,
				headers: ["Content-Type": "application/pdf", "Content-Length": "\(body.count)"],
				body: body
			)
		}

		let fetched = await makeAPI(store: store).fetchExternalContent(URL(string: "https://example.com/small.pdf")!)

		let bytes = try XCTUnwrap(fetched, "an in-bounds announced length is pre-sized and the body read in full")
		XCTAssertEqual(bytes, body)
	}

	// MARK: - Saving URL only

	func testSaveArticleSuccess() async throws {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			XCTAssertEqual(request.value(forHTTPHeaderField: "Prefer"), "return=representation")
			return .json(201, Fixtures.article(id: "url-saved"))
		}

		let confirmation = try await makeAPI(store: store).saveArticle(action: saveArticleAction(), url: "https://example.com/x", readlists: [])

		XCTAssertEqual(confirmation.article.id, "url-saved")
		XCTAssertEqual(confirmation.messages, [], "a server that predates the confirmation channel yields no copy, so the sheet keeps its own")
		let body = TestSupport.jsonObject(StubURLProtocol.records(path: "/queue").first!.body)
		XCTAssertEqual(body["url"] as? String, "https://example.com/x")
	}

	// MARK: - Saving content

	func testSaveContentUploadsAProvidedBodyThroughTheAuthedPath() async throws {
		let store = TestSupport.loggedInStore(access: "access-1")
		StubURLProtocol.setHandler { _, _ in .json(201, Fixtures.article(id: "content-saved")) }
		let body = Data("--b\r\nContent-Disposition: form-data; name=\"content\"\r\n\r\nhi\r\n--b--\r\n".utf8)

		try await makeAPI(store: store).saveContent(
			action: saveContentAction(),
			contentType: "multipart/form-data; boundary=b",
			body: body
		)

		let upload = try XCTUnwrap(StubURLProtocol.records(path: "/queue/save-content").first)
		XCTAssertEqual(upload.request.httpMethod, "POST")
		XCTAssertEqual(upload.request.value(forHTTPHeaderField: "Content-Type"), "multipart/form-data; boundary=b")
		XCTAssertEqual(
			upload.request.value(forHTTPHeaderField: "Authorization"), "Bearer access-1",
			"bytes staged by the extension upload on the app's one authenticated path, which refreshes a stale bearer"
		)
		XCTAssertEqual(upload.body, body, "the staged bytes go up byte for byte")
	}

	// MARK: - Account lockout

	func testSaveArticleSurfacesRefusalMessages() async {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in .json(403, Fixtures.accountLockedError()) }
		do {
			_ = try await makeAPI(store: store).saveArticle(action: saveArticleAction(), url: "https://example.com/x", readlists: [])
			XCTFail("Expected a message-only refusal")
		} catch let APIError.refused(messages) {
			XCTAssertEqual(messages.first?.type, "warning")
			XCTAssertEqual(messages.first?.content.type, "text/html")
			XCTAssertTrue(messages.first?.content.body.contains("readplace+verification@readplace.com") ?? false)
		} catch {
			XCTFail("Expected APIError.refused, got \(error)")
		}
	}

	func testSaveArticleSurfacesTheDailySaveLimitWithTheServersMessage() async {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			.json(429, Fixtures.sirenError(code: "daily_save_limit", message: "You've reached today's limit for new saves. Links you already saved still open."))
		}
		do {
			_ = try await makeAPI(store: store).saveArticle(action: saveArticleAction(), url: "https://example.com/x", readlists: [])
			XCTFail("Expected the daily save limit")
		} catch let error as APIError {
			XCTAssertTrue(error.isDailySaveLimit, "\(error)")
			XCTAssertEqual(error.errorDescription, "You've reached today's limit for new saves. Links you already saved still open.")
		} catch {
			XCTFail("Expected APIError.server, got \(error)")
		}
	}

	func testOnlyA429WithTheDailySaveLimitCodeIsTheDailySaveLimit() {
		XCTAssertFalse(APIError.server(status: 429, code: "ocr-page-quota", message: nil).isDailySaveLimit)
		XCTAssertFalse(APIError.server(status: 422, code: "daily_save_limit", message: nil).isDailySaveLimit)
		XCTAssertFalse(APIError.refused(messages: []).isDailySaveLimit)
	}

	func testSaveSurfacesARefusalEvenWhenItCannotRenderItsMessage() async {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			.json(403, Fixtures.messageRefusal([(type: "warning", mediaType: "text/markdown", body: "**locked**")]))
		}
		do {
			_ = try await makeAPI(store: store).saveArticle(action: saveArticleAction(), url: "https://example.com/x", readlists: [])
			XCTFail("Expected a refusal")
		} catch let APIError.refused(messages) {
			XCTAssertEqual(
				messages, [],
				"a media type the client can't render is dropped, and the refusal still stands as a refusal rather than degrading to a generic server error"
			)
		} catch {
			XCTFail("Expected APIError.refused, got \(error)")
		}
	}

	func testRefusalsAndAuthFailuresAreTheServersAnswerWhileAnyOtherFailureMayBeAStaleAddress() {
		for answered: Error in [
			APIError.refused(messages: []),
			APIError.unauthorized,
			APIError.noToken,
			APIError.server(status: 403, code: nil, message: nil),
			APIError.server(status: 429, code: "daily_save_limit", message: nil),
		] {
			XCTAssertTrue(
				APIError.isRefusalOrAuthFailure(answered),
				"\(answered) is the server's answer to the request itself — re-posting it would repeat a mutation the server deliberately rejected"
			)
		}
		for retriable: Error in [
			APIError.server(status: 404, code: nil, message: nil),
			APIError.server(status: 500, code: nil, message: nil),
			APIError.decoding,
			APIError.unsupportedMediaType("text/html"),
			URLError(.notConnectedToInternet),
		] {
			XCTAssertFalse(APIError.isRefusalOrAuthFailure(retriable), "\(retriable) may be a stale address worth one re-discovery")
		}
	}

	func testSaveRefusalDropsAMalformedMessageButKeepsTheValidOne() async {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			.json(403, """
			{ "class": ["error"], "properties": { "messages": [
				{ "type": "warning" },
				{ "type": "warning", "content": { "type": "text/html", "body": "show me" } }
			] } }
			""")
		}
		do {
			_ = try await makeAPI(store: store).saveArticle(action: saveArticleAction(), url: "https://example.com/x", readlists: [])
			XCTFail("Expected a refusal")
		} catch let APIError.refused(messages) {
			XCTAssertEqual(
				messages.map(\.content.body), ["show me"],
				"one malformed message is dropped on its own; the refusal and its valid sibling survive"
			)
		} catch {
			XCTFail("Expected APIError.refused, got \(error)")
		}
	}

	func testSaveArticleDropsAMalformedConfirmationMessageButStillSaves() async throws {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			.json(201, """
			{ "class": ["article"], "properties": { "id": "saved-1", "url": "https://example.com/x", "messages": [
				{ "type": "success" },
				{ "type": "success", "content": { "type": "text/html", "body": "Article saved" } }
			] } }
			""")
		}

		let confirmation = try await makeAPI(store: store).saveArticle(action: saveArticleAction(), url: "https://example.com/x", readlists: [])

		XCTAssertEqual(confirmation.article.id, "saved-1", "the accepted save still decodes as the article it created")
		XCTAssertEqual(
			confirmation.messages.map(\.content.body), ["Article saved"],
			"one malformed confirmation message is dropped on its own rather than failing the whole save response"
		)
	}

	func testSaveKeepsOnlyRenderableMessagesInAMixedRefusal() async {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			.json(403, Fixtures.messageRefusal([
				(type: "warning", mediaType: "text/markdown", body: "skip me"),
				(type: "warning", mediaType: "text/html", body: "show me"),
			]))
		}
		do {
			_ = try await makeAPI(store: store).saveArticle(action: saveArticleAction(), url: "https://example.com/x", readlists: [])
			XCTFail("Expected a refusal")
		} catch let APIError.refused(messages) {
			XCTAssertEqual(messages.map(\.content.type), ["text/html"], "unknown media types are dropped, text/html kept")
			XCTAssertEqual(messages.first?.content.body, "show me")
		} catch {
			XCTFail("Expected APIError.refused, got \(error)")
		}
	}

	// MARK: - Updating status

	func testInvokePostsTheFieldValueUrlencodedAndFollowsRedirect() async throws {
		// The client supplies no field knowledge: it posts the server-declared
		// field's own `value`, encoded per the action's `type` (urlencoded → form
		// body). A bare invoke(action:) is sufficient — no hardcoded status.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/queue/a1/status":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "remaining")]))
			default:
				return .json(404, "{}")
			}
		}

		let page = try await makeAPI(store: store).invoke(action: updateStatusAction(statusValue: "read"))

		let statusRecord = try XCTUnwrap(StubURLProtocol.records(path: "/queue/a1/status").first)
		XCTAssertEqual(statusRecord.request.httpMethod, "POST")
		XCTAssertEqual(statusRecord.request.value(forHTTPHeaderField: "Content-Type"), "application/x-www-form-urlencoded")
		XCTAssertEqual(
			TestSupport.formFields(statusRecord.body)["status"], "read",
			"the status comes from the declared field's value, not a client constant"
		)
		XCTAssertNil(
			statusRecord.request.value(forHTTPHeaderField: "Prefer"),
			"the representation rides the followed redirect, so none is requested"
		)
		XCTAssertEqual(StubURLProtocol.records(path: "/queue").count, 1, "the 303 to /queue is followed")
		XCTAssertEqual(
			page?.articles.map(\.id), ["remaining"],
			"the followed collection is returned as the post-action truth for the caller to adopt"
		)
	}

	func testInvokeReturnsNoPageWhenTheResponseIsNotACollection() async throws {
		// An invoke may land on any representation. A Siren body without the
		// `collection` class (here: an article entity) is no re-list direction —
		// and because every SirenCollection field is optional, the class is the
		// only honest discriminator against misreading an entity as a list.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/queue/a1/status"
				? .json(200, Fixtures.article(id: "a1"))
				: .json(404, "{}")
		}

		let page = try await makeAPI(store: store).invoke(action: updateStatusAction(statusValue: "read"))

		XCTAssertNil(page, "a non-collection response carries no post-action list to adopt")
	}

	func testInvokeReturnsNoPageWhenTheResponseIsNotSiren() async throws {
		// A 2xx in a media type the client doesn't speak still confirms the invoke
		// (the protocol-level outcome), but carries no collection to adopt.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/queue/a1/status"
				? StubURLProtocol.Stub(
					status: 200,
					headers: ["Content-Type": "text/html"],
					body: Data("<!doctype html>".utf8)
				)
				: .json(404, "{}")
		}

		let page = try await makeAPI(store: store).invoke(action: updateStatusAction(statusValue: "read"))

		XCTAssertNil(page, "a non-Siren response carries no post-action list to adopt")
	}

	func testInvokeTakesTheStatusFromTheFieldValueNotAClientConstant() async throws {
		// A server that targets a different status drives that exact value into the
		// body — proving the client never hardcodes "read".
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/queue"
				? .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "remaining")]))
				: .redirect(to: "/queue")
		}

		_ = try await makeAPI(store: store).invoke(action: updateStatusAction(statusValue: "archived"))

		XCTAssertEqual(
			TestSupport.formFields(StubURLProtocol.records(path: "/queue/a1/status").first!.body)["status"],
			"archived",
			"whatever status the field value declares is what gets posted"
		)
	}

	func testInvokeEncodesAGetActionsFieldValuesAsQueryItemsWithNoBody() async throws {
		// A GET action (e.g. `search`) carries no body — the field values are the
		// query string. The generic invoker must put the server-declared field value
		// on the URL, not in the httpBody, and send no Content-Type.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/queue"
				? .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
				: .json(404, "{}")
		}
		let search = SirenAction(
			name: "search", href: "/queue", method: "GET", title: nil, type: nil,
			fields: [SirenField(name: "status", type: "text", value: "unread")]
		)

		_ = try await makeAPI(store: store).invoke(action: search)

		let record = try XCTUnwrap(StubURLProtocol.records(path: "/queue").first)
		XCTAssertEqual(record.request.httpMethod, "GET")
		let query = try XCTUnwrap(URLComponents(url: try XCTUnwrap(record.request.url), resolvingAgainstBaseURL: false)?.queryItems)
		XCTAssertEqual(
			query.first { $0.name == "status" }?.value, "unread",
			"a GET action's field value rides the URL query, not the body"
		)
		XCTAssertTrue(record.body.isEmpty, "a GET carries no body")
		XCTAssertNil(
			record.request.value(forHTTPHeaderField: "Content-Type"),
			"a GET sets no Content-Type — there is nothing to encode in a body"
		)
	}

	func testInvokingAGetActionAsksTheOrigin() async throws {
		StubURLProtocol.setHandler { _, _ in .json(200, Fixtures.collection(entitiesJSON: [])) }
		let search = SirenAction(name: "search", href: "/queue", method: "GET", title: nil, type: nil, fields: nil)

		_ = try await makeAPI(store: TestSupport.loggedInStore()).invoke(action: search)

		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadRevalidatingCacheData],
			"a search answers from the server, never from a list copy the app kept for offline"
		)
	}

	func testTheListAFormActionLandsOnComesFromTheOrigin() async throws {
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/queue/a1/status"
				? .redirect(to: "/queue?status_changed=read&status_article=a1")
				: .json(200, Fixtures.collection(entitiesJSON: []))
		}

		_ = try await makeAPI(store: TestSupport.loggedInStore()).invoke(action: updateStatusAction(statusValue: "read"))

		XCTAssertEqual(StubURLProtocol.records.map { $0.request.url?.path }, ["/queue/a1/status", "/queue"])
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadRevalidatingCacheData, .reloadRevalidatingCacheData],
			"the same mark-as-read lands on the same URL each time, so the list it lands on must never be a copy kept from last time"
		)
	}

	func testTheListAJSONActionLandsOnComesFromTheOrigin() async throws {
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/queue/a1/status"
				? .redirect(to: "/queue?status_changed=read&status_article=a1")
				: .json(200, Fixtures.collection(entitiesJSON: []))
		}
		let action = SirenAction(
			name: "update-status", href: "/queue/a1/status", method: "POST", title: nil, type: "application/json",
			fields: [SirenField(name: "status", type: "text", value: "read")]
		)

		_ = try await makeAPI(store: TestSupport.loggedInStore()).invoke(action: action)

		XCTAssertEqual(StubURLProtocol.records.map { $0.request.url?.path }, ["/queue/a1/status", "/queue"])
		XCTAssertEqual(
			StubURLProtocol.records.map { $0.request.cachePolicy }, [.reloadRevalidatingCacheData, .reloadRevalidatingCacheData]
		)
	}

	func testInvokeJSONTypedActionSendsAJSONBodyMatchingTheDeclaredType() async throws {
		// An action whose declared type is application/json must post a JSON body —
		// not a form-encoded body under a JSON Content-Type. The body encoding follows
		// the action's own `type`, so a future JSON-bodied flat action invokes correctly.
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/queue/a1/status" ? .json(200, "{}") : .json(404, "{}")
		}
		let action = SirenAction(
			name: "update-status", href: "/queue/a1/status", method: "POST",
			title: nil, type: "application/json",
			fields: [SirenField(name: "status", type: "text", value: "read")]
		)

		_ = try await makeAPI(store: store).invoke(action: action)

		let record = try XCTUnwrap(StubURLProtocol.records(path: "/queue/a1/status").first)
		XCTAssertEqual(
			record.request.value(forHTTPHeaderField: "Content-Type"), "application/json",
			"the request is labelled with the action's declared JSON type"
		)
		XCTAssertEqual(
			TestSupport.jsonObject(record.body)["status"] as? String, "read",
			"a JSON-typed action posts a JSON body, not a form-encoded one under a JSON header"
		)
	}

	func testInvokeSurfacesServerErrorOnFailureStatus() async {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { _, _ in
			.json(500, Fixtures.sirenError(code: "boom", message: "nope"))
		}
		do {
			_ = try await makeAPI(store: store).invoke(action: updateStatusAction(), values: ["status": "read"])
			XCTFail("Expected a server error")
		} catch let error as APIError {
			// The client verifies the protocol-level outcome only: any non-2xx/3xx
			// is a generic server error, with no special-casing of a status code.
			guard case .server(let status, _, _) = error else {
				return XCTFail("Expected .server, got \(error)")
			}
			XCTAssertEqual(status, 500)
		} catch {
			XCTFail("Expected APIError.server, got \(error)")
		}
	}

	// MARK: - Reader session

	func testBootstrapSessionParsesSessionCookieFromSetCookieHeader() async throws {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			XCTAssertEqual(request.url?.path, "/auth/session")
			XCTAssertEqual(request.httpMethod, "POST")
			return StubURLProtocol.Stub(
				status: 204,
				headers: ["Set-Cookie": "hutch_sid=sess-abc; Path=/; HttpOnly"]
			)
		}

		let cookies = try await makeAPI(store: store).bootstrapSession()

		XCTAssertEqual(cookies.count, 1)
		XCTAssertEqual(cookies.first?.value, "sess-abc")
	}

	func testBootstrapSessionGivesUpAfterEightSecondsSoAFlakyConnectionFallsBackToTheStoredCopy() async throws {
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "hutch_sid=sess-abc; Path=/; HttpOnly"])
		}

		_ = try await makeAPI(store: TestSupport.loggedInStore()).bootstrapSession()

		XCTAssertEqual(StubURLProtocol.records(path: "/auth/session").map(\.request.timeoutInterval), [8])
	}

	func testBootstrapSessionRefreshesOnceWhenBearerExpired() async throws {
		let store = TestSupport.loggedInStore(access: "stale", refresh: "r1")
		var sessionAttempts = 0
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/auth/session":
				sessionAttempts += 1
				if sessionAttempts == 1 { return .json(401, "{}") }
				return StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "hutch_sid=fresh-sess; Path=/"])
			case "/oauth/token":
				return .json(200, Fixtures.tokenResponse(access: "fresh-access", refresh: "r2"))
			default:
				return .json(404, "{}")
			}
		}

		let cookies = try await makeAPI(store: store).bootstrapSession()

		XCTAssertEqual(cookies.first?.value, "fresh-sess")
		XCTAssertEqual(sessionAttempts, 2, "should retry once after refreshing the bearer")
		XCTAssertEqual(store.tokens?.accessToken.raw, "fresh-access")
	}

	func testBootstrapSessionKeepsTheCookieOutOfTheSharedJar() async throws {
		let host = try XCTUnwrap(URL(string: AppConfig.serverBaseURL)?.host)
		for stale in HTTPCookieStorage.shared.cookies?.filter({ $0.name == "hutch_sid" }) ?? [] {
			HTTPCookieStorage.shared.deleteCookie(stale)
		}
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "hutch_sid=isolated; Path=/; Domain=\(host)"])
		}

		_ = try await makeAPI(store: TestSupport.loggedInStore()).bootstrapSession()

		XCTAssertNil(
			HTTPCookieStorage.shared.cookies?.first { $0.name == "hutch_sid" },
			"the minted session cookie must never land in the process-wide shared jar"
		)
	}

	func testBootstrapSessionFollowsADiscoveredActionsHrefAndMethod() async throws {
		let store = TestSupport.loggedInStore()
		StubURLProtocol.setHandler { request, _ in
			XCTAssertEqual(request.url?.path, "/custom/session", "follows the action's href, not a hard-coded path")
			XCTAssertEqual(request.httpMethod, "POST")
			return StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "sess=discovered; Path=/"])
		}
		let action = SirenAction(
			name: "create-session", href: "/custom/session", method: "POST", title: nil, type: nil, fields: nil
		)

		let cookies = try await makeAPI(store: store).bootstrapSession(action: action)

		XCTAssertEqual(cookies.first?.value, "discovered")
	}

	func testMintBrowserHandoffFollowsADiscoveredActionsHrefAndMethod() async throws {
		StubURLProtocol.setHandler { request, _ in
			XCTAssertEqual(request.url?.path, "/custom/handoff", "follows the action's href, not a hard-coded path")
			XCTAssertEqual(request.httpMethod, "PUT")
			return .json(200, #"{"code":"discovered"}"#)
		}
		let action = SirenAction(
			name: "create-browser-handoff", href: "/custom/handoff", method: "PUT", title: nil, type: nil, fields: nil
		)

		let code = try await makeAPI(store: TestSupport.loggedInStore()).mintBrowserHandoff(action: action)

		XCTAssertEqual(code, "discovered")
	}

	func testMintBrowserHandoffPostsToTheFixedRouteWhenNoActionIsAdvertised() async throws {
		StubURLProtocol.setHandler { _, _ in .json(200, #"{"code":"fallback"}"#) }

		let code = try await makeAPI(store: TestSupport.loggedInStore()).mintBrowserHandoff()

		XCTAssertEqual(code, "fallback")
		let mint = try XCTUnwrap(StubURLProtocol.records(path: "/auth/handoff").first)
		XCTAssertEqual(mint.request.httpMethod, "POST")
		XCTAssertEqual(mint.request.timeoutInterval, 8)
	}

	func testMintBrowserHandoffRefreshesOnceWhenBearerExpired() async throws {
		let store = TestSupport.loggedInStore(access: "stale", refresh: "r1")
		var mintAttempts = 0
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/auth/handoff":
				mintAttempts += 1
				return mintAttempts == 1 ? .json(401, "{}") : .json(200, #"{"code":"after-refresh"}"#)
			case "/oauth/token":
				return .json(200, Fixtures.tokenResponse(access: "fresh-access", refresh: "r2"))
			default:
				return .json(404, "{}")
			}
		}

		let code = try await makeAPI(store: store).mintBrowserHandoff()

		XCTAssertEqual(code, "after-refresh")
		XCTAssertEqual(mintAttempts, 2)
	}

	func testMintBrowserHandoffSurfacesAServerRefusal() async {
		StubURLProtocol.setHandler { _, _ in .json(429, "{}") }

		do {
			_ = try await makeAPI(store: TestSupport.loggedInStore()).mintBrowserHandoff()
			XCTFail("a refused mint must throw")
		} catch APIError.server(let status, _, _) {
			XCTAssertEqual(status, 429)
		} catch {
			XCTFail("expected a server error, got \(error)")
		}
	}

	func testMintBrowserHandoffRejectsAResponseWithoutACode() async {
		for body in ["{}", #"{"code":""}"#] {
			StubURLProtocol.setHandler { _, _ in .json(200, body) }

			do {
				_ = try await makeAPI(store: TestSupport.loggedInStore()).mintBrowserHandoff()
				XCTFail("\(body) carries no usable code")
			} catch APIError.decoding {
			} catch {
				XCTFail("expected a decoding error for \(body), got \(error)")
			}
		}
	}

	func testBootstrapSessionReturnsOnlyTheCookiesThisResponseSet() async throws {
		let config = TestSupport.stubbedConfiguration()
		// A cookie an earlier request left in the jar must not be handed back as one
		// this mint set — the store holds every cookie for the host, not just the
		// response's.
		config.httpCookieStorage?.setCookie(TestSupport.sessionCookie(value: "old", name: "leftover"))
		StubURLProtocol.setHandler { _, _ in
			StubURLProtocol.Stub(status: 204, headers: ["Set-Cookie": "hutch_sid=minted; Path=/"])
		}
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: TestSupport.loggedInStore(),
			nativeUserAgent: TestSupport.nativeUserAgent, sessionConfiguration: config
		)

		let cookies = try await api.bootstrapSession()

		XCTAssertEqual(cookies.map(\.name), ["hutch_sid"], "the stale jar cookie is excluded")
		XCTAssertEqual(cookies.first?.value, "minted")
	}

	func testBootstrapSessionReadsAReMintedSessionCookieBackFromTheJarDiff() async throws {
		let config = TestSupport.stubbedConfiguration()
		// A prior mint left hutch_sid in the jar and an earlier request left hutch_vid;
		// this mint rotates the session id and leaves hutch_vid untouched.
		config.httpCookieStorage?.setCookie(TestSupport.sessionCookie(value: "old"))
		config.httpCookieStorage?.setCookie(TestSupport.sessionCookie(value: "v1", name: "hutch_vid"))
		StubURLProtocol.setHandler { _, _ in
			// A stubbed URLProtocol response never lands its `Set-Cookie` in the session
			// jar — cookie acceptance lives in the native HTTP protocol this stub replaces —
			// so plant the rotated id the way URLSession would: mid-request, after
			// bootstrapSession's snapshot and before sessionCookies re-reads the jar. That
			// is what exercises the jar-diff path instead of the Set-Cookie header fallback.
			config.httpCookieStorage?.setCookie(TestSupport.sessionCookie(value: "new"))
			return StubURLProtocol.Stub(status: 204)
		}
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: TestSupport.loggedInStore(),
			nativeUserAgent: TestSupport.nativeUserAgent, sessionConfiguration: config
		)

		let cookies = try await api.bootstrapSession()

		XCTAssertEqual(cookies.map(\.name), ["hutch_sid"], "the unchanged hutch_vid is excluded as prior")
		XCTAssertEqual(cookies.first?.value, "new", "the rotated hutch_sid is read from the jar diff, not a header")
	}

	func testBootstrapSessionTreatsAResponseThatSetsNoNewCookieAsAFailedMint() async {
		let config = TestSupport.stubbedConfiguration()
		// A stale jar cookie must not disguise a mint that set nothing as a success.
		config.httpCookieStorage?.setCookie(TestSupport.sessionCookie(value: "old"))
		StubURLProtocol.setHandler { _, _ in StubURLProtocol.Stub(status: 204) }
		let api = ReadplaceAPI(
			baseURL: AppConfig.serverBaseURL, store: TestSupport.loggedInStore(),
			nativeUserAgent: TestSupport.nativeUserAgent, sessionConfiguration: config
		)

		do {
			_ = try await api.bootstrapSession()
			XCTFail("a response that sets no new cookie is a failed mint")
		} catch let error as APIError {
			guard case .decoding = error else {
				return XCTFail("Expected .decoding, got \(error)")
			}
		} catch {
			XCTFail("Expected APIError.decoding, got \(error)")
		}
	}
}

import Foundation
import os

enum APIError: LocalizedError {
	case noToken
	case unauthorized
	case server(status: Int, code: String?, message: String?)
	/// The server refused the request with messages for the client to render.
	/// Carries the server-authored messages; the refusal models no action — there
	/// is nothing for the client to invoke, only something for the user to read.
	case refused(messages: [ServerMessage])
	/// The response carried a body in a media type the client doesn't speak (not
	/// the negotiated Siren type). Surfaced honestly rather than blind-decoded — a
	/// proxy login page or a future media type is "I don't understand this," not a
	/// generic "couldn't read the response."
	case unsupportedMediaType(String?)
	case decoding

	var errorDescription: String? {
		switch self {
		case .noToken: return CatalogText.errorsApiNoToken.text
		case .unauthorized: return CatalogText.errorsApiUnauthorized.text
		case .server(let status, let code, let message):
			return message ?? code.map { CatalogFormat.errorsApiServerWithCode(status: status, code: $0) } ?? CatalogFormat.errorsApiServerPlain(status: status)
		case .refused(let messages):
			let serverCopy = messages.map(\.plainText).joined(separator: "\n")
			return serverCopy.isEmpty ? CatalogText.errorsApiRefusedFallback.text : serverCopy
		case .unsupportedMediaType: return CatalogText.errorsApiUnsupportedMediaType.text
		case .decoding: return CatalogText.errorsApiDecoding.text
		}
	}
}

extension APIError {
	static func isRefusalOrAuthFailure(_ error: Error) -> Bool {
		guard let apiError = error as? APIError else { return false }
		switch apiError {
		case .refused, .unauthorized, .noToken: return true
		case .server(let status, _, _): return status == 403 || status == 429
		case .unsupportedMediaType, .decoding: return false
		}
	}

	var isDailySaveLimit: Bool {
		guard case .server(429, "daily_save_limit", _) = self else { return false }
		return true
	}
}

/// One page of the reading-list collection plus the collection-level actions
/// and pagination links the server advertised.
struct ReadlistPage {
	let articles: [Article]
	let nextHref: String?
	let nextIsOfflinePrefetch: Bool
	let rootHref: String?
	let homeHref: String?
	let uploadHref: String?
	let browseReadlists: [Readlist]
	/// Every collection-level action and navigable link the server advertised, in
	/// wire order — the complete set, so the share-sheet save journey can still find
	/// its bespoke action by name (`action(named:)`, below). The toolbar does not
	/// render this set verbatim: it derives its own subset client-side
	/// (`toolbarAffordances`) by mapping each affordance's wire token to its
	/// presentation and dropping the ones it can't present as a toolbar control —
	/// a structural navigation link the client follows itself, or a capture-only
	/// save iOS can only reach through the Share Sheet.
	let affordances: [Affordance]
	let warning: SirenWarning?
	/// Server-authored notices the client may surface generically (e.g. the Share
	/// Extension's "don't close this" caption during a save). Only the renderable
	/// ones are kept — a message in a media type this client can't present is
	/// dropped rather than shown as raw text (be liberal in what you accept,
	/// conservative in what you render), so the caller renders whatever survives
	/// without re-checking. Empty when the server offered none.
	let noticeMessages: [ServerMessage]
	let tabs: [ReadlistTab]
	let readlists: [Readlist]
	let appearance: String?
	let hint: CollectionHint?
	let isStoredCopy: Bool
	let sirenBody: Data?
	let redirectChain: [String]

	init(collection: SirenCollection, sirenBody: Data? = nil, isStoredCopy: Bool = false, redirectChain: [String] = []) {
		articles = (collection.entities ?? []).compactMap(Article.init(entity:))
		let links = collection.links ?? []
		let next = links.first { $0.rel.contains("next") }
		nextHref = next?.href
		nextIsOfflinePrefetch = next?.classes?.contains("offline-prefetch") == true
		homeHref = links.first { $0.rel.contains("home") }?.href
		rootHref = links.first { $0.rel.contains("root") }?.href
		uploadHref = links.first { $0.rel.contains("upload") }?.href
		let actionAffordances = (collection.actions ?? []).compactMap(Affordance.init(action:))
		let linkAffordances = links.compactMap(Affordance.init(link:))
		affordances = actionAffordances + linkAffordances
		warning = collection.properties?.warning
		noticeMessages = (collection.properties?.messages ?? []).filter(\.isRenderable)
		tabs = (collection.properties?.tabs ?? []).map(ReadlistTab.init(tab:))
		readlists = (collection.properties?.readlists ?? []).map(Readlist.init(entry:))
		browseReadlists = collection.properties?.browseReadlists?.map(Readlist.init(entry:)) ?? readlists
		appearance = collection.properties?.appearance
		hint = collection.properties?.hint
		self.isStoredCopy = isStoredCopy
		self.sirenBody = sirenBody
		self.redirectChain = redirectChain
	}

	var currentTabHref: String? { tabs.first(where: \.isCurrent)?.href }

	var currentReadlistHref: String? { browseReadlists.first(where: \.isCurrent)?.href }

	/// The advertised action with this name, when present and invokable. The
	/// share-sheet save journey needs a specific action to build its bespoke body
	/// (a captured-HTML or URL-only POST), which is the contract's sanctioned
	/// exception for actions with special bodies — distinct from the looped
	/// toolbar rendering, which never selects an affordance by name.
	func action(named name: String) -> SirenAction? {
		for affordance in affordances {
			if let action = affordance.action, action.name == name { return action }
		}
		return nil
	}
}

/// A Siren client for the Readplace reading list, replicating the browser
/// extension's walker: it speaks `application/vnd.siren+json`, presents a
/// Bearer token, refreshes once on `401`, and follows server-declared hrefs
/// rather than constructing them.
final class ReadplaceAPI {
	private static let logger = Logger(subsystem: "com.readplace", category: "ReadplaceAPI")

	let baseURL: String
	private let nativeUserAgent: String
	private let oauth: OAuthService
	private let session: URLSession
	private let readStorefront: ReadStorefrontCountry
	// Fetches third-party content (e.g. a PDF the user shared) with no delegate
	// and never via `send()`, so neither the bearer nor the redirect-preserving
	// re-attachment can leak the Readplace `Authorization` header to that origin.
	private let externalSession: URLSession
	/// Conservative ceiling on bytes pulled into the extension for an external
	/// content fetch. Well under the server's `MAX_PDF_BYTES` OCR ceiling: that is
	/// an origin-side limit, whereas the share extension holds the fetched bytes in a
	/// tight memory budget. `fetchExternalContent` streams the body and stops the
	/// moment the running total crosses this ceiling (refusing outright when the
	/// response announces an oversize length), so an oversize resource degrades to a
	/// URL-only save without ever being buffered whole.
	private let maxExternalContentBytes: Int

	static let defaultMaxExternalContentBytes = 25 * 1024 * 1024

	private static let sessionMintTimeout: TimeInterval = 8

	private static let listReadTimeout: TimeInterval = 10

	private static let uploadConfirmTimeout: TimeInterval = 45

	// Defaults to an ephemeral configuration so the session's cookie jar is its
	// own isolated, in-memory store rather than process-wide `HTTPCookieStorage.shared`:
	// the session cookie minted by `bootstrapSession` must not linger in the shared
	// jar where it would outlive the session and leak across sign-outs.
	init(
		baseURL: String,
		oauth: OAuthService,
		nativeUserAgent: String,
		sessionConfiguration: URLSessionConfiguration = .ephemeral,
		readStorefront: @escaping ReadStorefrontCountry,
		maxExternalContentBytes: Int = ReadplaceAPI.defaultMaxExternalContentBytes
	) {
		self.baseURL = baseURL
		self.readStorefront = readStorefront
		self.nativeUserAgent = nativeUserAgent
		self.oauth = oauth
		// URLSession retains its delegate until invalidated, so the redirect
		// handler stays alive for the session's lifetime.
		self.session = URLSession(
			configuration: sessionConfiguration,
			delegate: RedirectHeaderPreservingDelegate(followsRedirects: true),
			delegateQueue: nil
		)
		let externalConfiguration = session.configuration
		externalConfiguration.urlCache = nil
		self.externalSession = URLSession(configuration: externalConfiguration)
		self.maxExternalContentBytes = maxExternalContentBytes
	}

	// MARK: - Reading list

	/// Loads a collection page. With no `path`, starts at the entry point — the
	/// one URL the client knows — and follows wherever the server redirects;
	/// otherwise it follows a link href the server already handed back (e.g. the
	/// `next` link).
	func loadReadlist(path: String? = nil) async throws -> ReadlistPage {
		try await loadReadlist(path: path, cachePolicy: .reloadRevalidatingCacheData, timeout: Self.listReadTimeout)
	}

	func prefetchReadlist(path: String) async throws -> ReadlistPage {
		try await loadReadlist(path: path, cachePolicy: .reloadRevalidatingCacheData, timeout: Self.listReadTimeout, isPrefetch: true)
	}

	func discoverReadlist() async throws -> ReadlistPage {
		try await loadReadlist(path: nil, cachePolicy: .useProtocolCachePolicy, timeout: nil)
	}

	func rediscoverReadlist(path: String? = nil) async throws -> ReadlistPage {
		try await loadReadlist(path: path, cachePolicy: .reloadIgnoringLocalCacheData, timeout: nil)
	}

	func followReadlist(path: String? = nil) async throws -> ReadlistPage {
		try await loadReadlist(path: path, cachePolicy: .reloadIgnoringLocalCacheData, timeout: Self.listReadTimeout)
	}

	private func loadReadlist(
		path: String?, cachePolicy: URLRequest.CachePolicy, timeout: TimeInterval?, isPrefetch: Bool = false
	) async throws -> ReadlistPage {
		let url: URL
		if let path {
			url = try absoluteURL(path)
		} else {
			guard let entry = URL(string: "\(baseURL)/") else { throw APIError.decoding }
			url = entry
		}
		var request = URLRequest(url: url)
		request.httpMethod = "GET"
		request.cachePolicy = cachePolicy
		if let timeout { request.timeoutInterval = timeout }
		if isPrefetch { request.setValue("prefetch", forHTTPHeaderField: "Sec-Purpose") }
		let (data, http, redirectChain) = try await send(request)
		guard http.statusCode == 200 else { throw apiError(from: data, status: http.statusCode) }
		return ReadlistPage(
			collection: try decodeSiren(SirenCollection.self, data: data, response: http),
			sirenBody: data,
			redirectChain: redirectChain
		)
	}

	/// Invokes a simple entity action via its own server-declared href, method and
	/// type — the single generic path for actions whose body is a flat field set
	/// (e.g. `update-status`), so a newly-advertised entity action is
	/// invokable with no new per-operation code. The caller supplies values only
	/// for the field names whose semantics the protocol fixes (`status`); the
	/// action's own declared field defaults fill the rest, and a field the caller
	/// neither supplies nor the server defaults is simply omitted. A successful
	/// follow (a 2xx/3xx, after the redirect-preserving delegate re-attaches auth
	/// across any redirect) confirms the invoke; anything else surfaces as a server
	/// error. Returns the followed response's collection when the server drove the
	/// client back to one — the post-action truth the caller adopts, carrying
	/// whatever changed elsewhere (e.g. an item marked unread on the website) — or
	/// nil when the response is no collection: the server directed no re-list.
	func invoke(action: SirenAction, values: [String: String] = [:]) async throws -> ReadlistPage? {
		var fields = values
		for declared in action.fields ?? [] where fields[declared.name] == nil {
			if let value = declared.value { fields[declared.name] = value }
		}
		var request = try invocationRequest(for: action, fields: fields)
		request.cachePolicy = .reloadRevalidatingCacheData
		let (data, http, _) = try await send(request)
		guard (200...399).contains(http.statusCode) else {
			throw apiError(from: data, status: http.statusCode)
		}
		return postActionCollection(data: data, response: http)
	}

	/// The collection the server drove a successful action back to, or nil when
	/// the response is not one. Decoded leniently on purpose: an action may land
	/// on any representation (an entity, an empty body, a non-Siren page), and
	/// none of those is an error — it just means the server issued no re-list
	/// direction. The `collection` class is the discriminator because every
	/// `SirenCollection` field is optional, so any JSON object would otherwise
	/// pass the decode.
	private func postActionCollection(data: Data, response: HTTPURLResponse) -> ReadlistPage? {
		guard isSirenMediaType(response.value(forHTTPHeaderField: "Content-Type")),
			let collection = try? JSONDecoder().decode(SirenCollection.self, from: data),
			(collection.`class` ?? []).contains("collection")
		else { return nil }
		return ReadlistPage(collection: collection, sirenBody: data)
	}

	// MARK: - Reader session

	/// Mints a browser session from the current bearer token and returns the cookies
	/// this mint added to or changed in the session jar — the freshly-set session id,
	/// not the cookies an earlier request already left there (`sessionCookies` has the
	/// exact rule). The in-app reader injects them so the cookie-authenticated reader
	/// page (and its in-reader XHRs) load without bouncing to a sign-in page. Follows
	/// the server-declared `action`'s href and method when the collection advertised one
	/// (`create-session`), so the endpoint can move without an app release; falls back to
	/// a fixed path only for a server that hasn't advertised the action yet (an older
	/// shipped build must keep working). The client never selects a cookie by name — it
	/// forwards whatever this exchange changed. Reuses `send()`, so a stale bearer is
	/// refreshed once before the session is minted; a mint that changes no jar cookie and
	/// sets no `Set-Cookie` header is a failed mint.
	func bootstrapSession(action: SirenAction? = nil) async throws -> [HTTPCookie] {
		let url: URL
		let method: String
		if let action {
			url = try absoluteURL(action.href)
			method = action.method
		} else {
			guard let fallback = URL(string: "\(baseURL)/auth/session") else { throw APIError.decoding }
			url = fallback
			method = "POST"
		}
		var request = URLRequest(url: url)
		request.httpMethod = method
		request.timeoutInterval = Self.sessionMintTimeout
		// Snapshot the jar before the request so `sessionCookies` can tell a cookie
		// this mint sets apart from one an earlier request already left behind.
		let priorCookies = Set(
			(session.configuration.httpCookieStorage?.cookies(for: url) ?? []).map(CookieIdentity.init)
		)
		let (data, http, _) = try await send(request)
		guard (200...299).contains(http.statusCode) else {
			throw apiError(from: data, status: http.statusCode)
		}
		let cookies = sessionCookies(from: http, url: url, excluding: priorCookies)
		guard !cookies.isEmpty else { throw APIError.decoding }
		await oauth.recordAuthEvent(.sessionBridgeCompleted, outcome: .success, reason: .oauthBridge)
		let storefront = await readStorefront()
		return cookies + [storefront?.cookie(for: url)].compactMap { $0 }
	}

	private struct BrowserHandoffCode: Decodable {
		let code: String
	}

	func mintBrowserHandoff(action: SirenAction? = nil) async throws -> String {
		var request = URLRequest(url: try absoluteURL(action?.href ?? "/auth/handoff"))
		request.httpMethod = action?.method ?? "POST"
		request.timeoutInterval = Self.sessionMintTimeout
		let (data, http, _) = try await send(request)
		guard (200...299).contains(http.statusCode) else {
			throw apiError(from: data, status: http.statusCode)
		}
		guard let minted = try? JSONDecoder().decode(BrowserHandoffCode.self, from: data), !minted.code.isEmpty else {
			throw APIError.decoding
		}
		await oauth.recordAuthEvent(.sessionBridgeCompleted, outcome: .success, reason: .browserHandoff)
		return minted.code
	}

	/// Identity of a jar cookie for the before/after comparison in `sessionCookies`.
	/// Re-reading the jar hands back fresh `HTTPCookie` instances for the same
	/// cookie, so object identity can't decide whether a cookie is one this mint
	/// set — name, domain, path, and value can. Value is part of the key so a
	/// re-issued cookie (same name, new value) still reads as freshly set.
	private struct CookieIdentity: Hashable {
		let name: String
		let domain: String
		let path: String
		let value: String
		init(_ cookie: HTTPCookie) {
			name = cookie.name
			domain = cookie.domain
			path = cookie.path
			value = cookie.value
		}
	}

	/// Returns the session jar's `prior`-to-now delta — the cookies this exchange added
	/// or changed, keyed by `CookieIdentity` — read from the session's own cookie jar.
	/// The configuration isolates that jar (an ephemeral store, not
	/// `HTTPCookieStorage.shared`) so the cookies URLSession just parsed never touch the
	/// process-wide jar. Reading the already-parsed cookies back from the store, rather
	/// than re-splitting `allHeaderFields`, sidesteps a spec hazard: repeated `Set-Cookie`
	/// headers must not be folded into one comma-joined value, so header re-splitting is
	/// unsafe once a response sets more than one cookie. Excluding `prior` drops the
	/// cookies an earlier request left in the jar — keeping the caller's
	/// empty-means-failed-mint check honest, and deliberately dropping a signal the server
	/// re-sets on every Siren response (e.g. `hutch_ext_alive`) with an unchanged value:
	/// already in `prior` from the readlist load that precedes a mint, re-set unchanged it
	/// never enters the delta, and injecting it into the reader would fake
	/// extension-installed onboarding from the app. The delta is why this is not literally
	/// "every cookie the response set": a cookie re-set with an unchanged value is
	/// recovered only by the `Set-Cookie` header fallback below, and only when the whole
	/// delta is empty — which is also how environments that don't populate the store (a
	/// stubbed `URLProtocol` under test) are served.
	private func sessionCookies(
		from response: HTTPURLResponse,
		url: URL,
		excluding prior: Set<CookieIdentity>
	) -> [HTTPCookie] {
		if let stored = session.configuration.httpCookieStorage?.cookies(for: url) {
			let fresh = stored.filter { !prior.contains(CookieIdentity($0)) }
			if !fresh.isEmpty { return fresh }
		}
		guard let headers = response.allHeaderFields as? [String: String] else { return [] }
		return HTTPCookie.cookies(withResponseHeaderFields: headers, for: url)
	}

	// MARK: - Saving

	/// Fetches third-party content the user shared (e.g. a PDF) so the bytes can
	/// be uploaded via `save-content`. Uses `externalSession` — never `send()` —
	/// so the Readplace bearer is never attached. Streams the body and aborts the
	/// moment the running total exceeds `maxExternalContentBytes` (and refuses a
	/// response whose announced length already exceeds it), so an oversize resource
	/// — a large scanned PDF, say — never lands in the extension's memory budget
	/// whole; returns nil on any non-2xx, oversize, or transport failure so the
	/// caller degrades to a URL-only save.
	func fetchExternalContent(_ url: URL) async -> Data? {
		var request = URLRequest(url: url)
		request.httpMethod = "GET"
		guard let (stream, response) = try? await externalSession.bytes(for: request),
			let http = response as? HTTPURLResponse,
			(200...299).contains(http.statusCode),
			http.expectedContentLength <= Int64(maxExternalContentBytes)
		else { return nil }
		var data = Data()
		if http.expectedContentLength > 0 { data.reserveCapacity(Int(http.expectedContentLength)) }
		do {
			for try await byte in stream {
				data.append(byte)
				if data.count > maxExternalContentBytes { return nil }
			}
		} catch {
			return nil
		}
		return data
	}

	/// Saves a URL only (no captured HTML) via the `save-article` action.
	/// What the server said about an accepted save: the article it created or
	/// bumped, and the confirmation it wants the reader told — empty on a server
	/// that predates the channel, in which case the sheet keeps its own copy.
	struct SaveConfirmation {
		let article: Article
		let messages: [ServerMessage]
	}

	func preparePick(on page: ReadlistPage, url: String) async throws -> String? {
		guard let lookup = page.action(named: "lookup-article"),
			lookup.fields?.contains(where: { $0.name == "preparePick" }) == true else { return nil }
		let observation = try await invoke(action: lookup, values: ["url": url, "preparePick": "1"])
		return observation?.action(named: "save-article")?.fields?.first(where: { $0.name == "pickGesture" })?.value
	}

	@MainActor
	func saveArticle(
		action: SirenAction, url: String, readlists: Set<String>, pickGesture: String? = nil,
		onLinks: (([SirenLink]) -> Void)? = nil
	) async throws -> SaveConfirmation {
		var body: [String: Any] = ["url": url]
		body["pickGesture"] = pickGesture
		if !readlists.isEmpty, let field = action.fields?.first(where: { $0.name == "readlists" }) {
			body[field.name] = readlists.sorted()
		}
		var request = jsonRequest(try absoluteURL(action.href), method: action.method,
			contentType: action.type ?? "application/json", body: body)
		request.setValue("return=representation", forHTTPHeaderField: "Prefer")
		let (data, http, _) = try await send(request)
		guard http.statusCode == 201 || http.statusCode == 200 else {
			throw apiError(from: data, status: http.statusCode, onLinks: onLinks)
		}
		let entity = try decodeSiren(SirenEntity.self, data: data, response: http)
		guard let article = Article(entity: entity) else { throw APIError.decoding }
		onLinks?(entity.links ?? [])
		let messages = (entity.properties?.messages ?? []).filter(\.isRenderable)
		return SaveConfirmation(article: article, messages: messages)
	}

	func loadArticle(href: String) async throws -> Article {
		var request = URLRequest(url: try absoluteURL(href))
		request.httpMethod = "GET"
		request.cachePolicy = .reloadIgnoringLocalCacheData
		request.timeoutInterval = Self.listReadTimeout
		let (data, http, _) = try await send(request)
		guard http.statusCode == 200 else { throw apiError(from: data, status: http.statusCode) }
		let entity = try decodeSiren(SirenEntity.self, data: data, response: http)
		guard let article = Article(entity: entity) else { throw APIError.decoding }
		return article
	}

	func saveContent(action: SirenAction, form: MultipartForm, attachment: Bool = false) async throws {
		try await saveContent(action: action, contentType: form.contentType, body: form.body, attachment: attachment)
	}

	func saveContent(action: SirenAction, contentType: String, body: Data, attachment: Bool = false, pickGesture: String? = nil) async throws {
		var request = URLRequest(url: try absoluteURL(action.href))
		request.httpMethod = action.method
		request.setValue(contentType, forHTTPHeaderField: "Content-Type")
		if attachment {
			request.setValue("1", forHTTPHeaderField: "X-Readplace-Attachment")
			request.setValue(pickGesture, forHTTPHeaderField: "X-Readplace-Pick-Gesture")
		}
		request.httpBody = body
		let (data, http, _) = try await send(request)
		guard (200...299).contains(http.statusCode) else {
			throw apiError(from: data, status: http.statusCode)
		}
	}

	// MARK: - Uploading a file

	func loadUploadEntry(href: String) async throws -> UploadEntry {
		try await uploadAnswer(to: uploadLookup(href: href))
	}

	func stageUpload(entry: UploadEntry, fileName: String, byteLength: Int) async throws -> StagedUpload {
		let request = try invocationRequest(for: entry.stage, fields: ["fileName": fileName, "byteLength": String(byteLength)])
		let staged: StagedUpload = try await uploadAnswer(to: request)
		guard staged.storage != nil else { throw APIError.decoding }
		return staged
	}

	func confirmUpload(_ confirm: UploadConfirm) async throws -> UploadSettlement {
		var request = URLRequest(url: try absoluteURL(confirm.href))
		request.httpMethod = confirm.method
		request.timeoutInterval = Self.uploadConfirmTimeout
		return try await uploadSettlement(of: request)
	}

	func askAboutUpload(selfHref: String) async throws -> UploadSettlement {
		try await uploadSettlement(of: uploadLookup(href: selfHref))
	}

	private func uploadLookup(href: String) throws -> URLRequest {
		var request = URLRequest(url: try absoluteURL(href))
		request.httpMethod = "GET"
		request.cachePolicy = .reloadIgnoringLocalCacheData
		return request
	}

	private func uploadSettlement(of request: URLRequest) async throws -> UploadSettlement {
		let (data, http, _) = try await send(request, followsRedirects: false)
		if http.statusCode == 303 { return .saved }
		return .staged(try decodeUpload(data, http))
	}

	private func uploadAnswer<T: Decodable>(to request: URLRequest) async throws -> T {
		let (data, http, _) = try await send(request, followsRedirects: false)
		return try decodeUpload(data, http)
	}

	private func decodeUpload<T: Decodable>(_ data: Data, _ http: HTTPURLResponse) throws -> T {
		if http.statusCode == 401 { throw APIError.unauthorized }
		guard (200...299).contains(http.statusCode) else { throw UploadRefusal(status: http.statusCode, body: data) }
		return try decodeSiren(T.self, data: data, response: http)
	}

	// MARK: - Transport

	private func send(
		_ request: URLRequest, followsRedirects: Bool = true, retryOn401: Bool = true, refreshed: OAuthService.RefreshResult? = nil
	) async throws -> (Data, HTTPURLResponse, [String]) {
		let credentials: OAuthService.Snapshot
		do { credentials = try await oauth.snapshot() }
		catch OAuthError.noRefreshToken { throw APIError.noToken }
		if let refreshed, credentials != refreshed.snapshot { throw OAuthError.sessionChanged }
		let token = credentials.tokens.accessToken.raw
		var authed = request
		if let proof = refreshed?.recoveryProof,
			let origin = URL(string: baseURL), let url = request.url,
			origin.scheme == url.scheme, origin.host == url.host, origin.port == url.port {
			authed.setValue(proof, forHTTPHeaderField: "X-Readplace-Refresh-Recovery")
		}
		authed.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
		authed.setValue(AppConfig.sirenMediaType, forHTTPHeaderField: "Accept")
		// Identifies this request as coming from the iOS app so the server records
		// onboarding completion per-user (Safari on the same phone can't see the
		// app's cookies, so it can't rely on the extension's cookie signals).
		authed.setValue(AppConfig.clientIos, forHTTPHeaderField: AppConfig.clientHeader)
		authed.setValue("1", forHTTPHeaderField: AppConfig.homeReadlistHeader)
		authed.setValue(AppConfig.saveContinuityBackground, forHTTPHeaderField: AppConfig.saveContinuityHeader)
		authed.setValue(await readStorefront()?.raw, forHTTPHeaderField: AppConfig.storefrontHeader)
		authed.setValue(nativeUserAgent, forHTTPHeaderField: "User-Agent")
		authed.setValue(AppLanguage.code, forHTTPHeaderField: AppLanguage.header)
		let redirects = RedirectHeaderPreservingDelegate(followsRedirects: followsRedirects)
		let (data, response) = try await session.data(for: authed, delegate: redirects)
		guard let http = response as? HTTPURLResponse else { throw APIError.decoding }
		if http.statusCode == 401 && retryOn401 {
			let result: OAuthService.RefreshResult
			do { result = try await oauth.refresh(after: credentials) }
			catch OAuthError.noRefreshToken { throw APIError.unauthorized }
			try Task.checkCancellation()
			return try await send(request, followsRedirects: followsRedirects, retryOn401: false, refreshed: result)
		}
		let followed = [authed.url].compactMap { $0 } + redirects.hops + [http.url].compactMap { $0 }
		return (data, http, followed.map(\.absoluteString))
	}

	private func jsonRequest(
		_ url: URL,
		method: String,
		contentType: String,
		body: [String: Any]
	) -> URLRequest {
		var request = URLRequest(url: url)
		request.httpMethod = method
		request.setValue(contentType, forHTTPHeaderField: "Content-Type")
		request.httpBody = try? JSONSerialization.data(withJSONObject: body)
		return request
	}

	private func formRequest(
		_ url: URL,
		method: String,
		contentType: String,
		fields: [String: String]
	) -> URLRequest {
		let queryItems = fields.map { URLQueryItem(name: $0.key, value: $0.value) }
		// A GET carries no body — the field values are the query string, so encode
		// them onto the URL and send no Content-Type. POST/other methods form-encode
		// the same values into the body per the action's declared `type`.
		if method.uppercased() == "GET" {
			guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
				preconditionFailure("absoluteURL produced a URL that does not parse as components: \(url)")
			}
			components.queryItems = queryItems
			guard let queried = components.url else {
				preconditionFailure("query items did not produce a valid URL for: \(url)")
			}
			var request = URLRequest(url: queried)
			request.httpMethod = method
			return request
		}
		var request = URLRequest(url: url)
		request.httpMethod = method
		request.setValue(contentType, forHTTPHeaderField: "Content-Type")
		var components = URLComponents()
		components.queryItems = queryItems
		request.httpBody = components.percentEncodedQuery.map { Data($0.replacingOccurrences(of: "+", with: "%2B").utf8) }
		return request
	}

	/// Builds the request for a generic action invocation, keeping the body in step
	/// with the action's declared `type`: a GET carries the fields as query items
	/// (no body); an `application/json` action sends a JSON body; any other type
	/// form-encodes the body. The contract ties the encoding to the declared
	/// `type`, so a JSON action must not ship a form-encoded body under a JSON
	/// `Content-Type` header.
	private func invocationRequest(for action: SirenAction, fields: [String: String]) throws -> URLRequest {
		let url = try absoluteURL(action.href)
		let type = action.type ?? "application/x-www-form-urlencoded"
		if action.method.uppercased() != "GET", MediaType.matches(type, "application/json") {
			return jsonRequest(url, method: action.method, contentType: type, body: fields)
		}
		return formRequest(url, method: action.method, contentType: type, fields: fields)
	}

	/// Resolves a server-declared href to an absolute URL, throwing when the href
	/// is missing or names a scheme the client doesn't act on — an action the
	/// client can't follow is a decode-level failure, not a silent no-op.
	private func absoluteURL(_ href: String?) throws -> URL {
		guard let href, let url = Href.resolve(href, baseURL: baseURL) else { throw APIError.decoding }
		return url
	}

	/// Decodes a body the client negotiated as Siren, verifying the response's
	/// media type first. A 200/201 carrying anything but the negotiated Siren type
	/// (a proxy HTML page, a future media type) is surfaced as
	/// `.unsupportedMediaType` rather than blind-decoded into a decode failure.
	private func decodeSiren<T: Decodable>(_ type: T.Type, data: Data, response: HTTPURLResponse) throws -> T {
		let contentType = response.value(forHTTPHeaderField: "Content-Type")
		guard isSirenMediaType(contentType) else { throw APIError.unsupportedMediaType(contentType) }
		do {
			return try JSONDecoder().decode(type, from: data)
		} catch {
			// The surfaced error stays the opaque `.decoding`; the underlying
			// DecodingError (which key/type mismatched) is only ever for the logs.
			// Marked private: a value-mismatch context can quote response bytes.
			Self.logger.error("Siren decode failed: \(String(describing: error), privacy: .private)")
			throw APIError.decoding
		}
	}

	/// Whether a `Content-Type` header is the negotiated Siren media type, ignoring
	/// any `;charset=…` parameters and surrounding case.
	private func isSirenMediaType(_ header: String?) -> Bool {
		MediaType.matches(header, AppConfig.sirenMediaType)
	}


	private func apiError(from data: Data, status: Int, onLinks: (([SirenLink]) -> Void)? = nil) -> APIError {
		if status == 401 { return .unauthorized }
		guard let body = try? JSONDecoder().decode(SirenError.self, from: data) else {
			return .server(status: status, code: nil, message: nil)
		}
		// A related link is navigation only. A queued save remains a message-only
		// response and a coded limit must still reach the upload retry path.
		if status == 409 || status == 429 { onLinks?(body.links ?? []) }
		if let messages = body.properties.messages {
			return .refused(messages: messages.filter(\.isRenderable))
		}
		return .server(status: status, code: body.properties.code, message: body.properties.message)
	}
}

private final class RedirectHeaderPreservingDelegate: NSObject, URLSessionTaskDelegate {
	private let lock = NSLock()
	private let followsRedirects: Bool
	private var followedHops: [URL?] = []

	init(followsRedirects: Bool) {
		self.followsRedirects = followsRedirects
	}

	var hops: [URL] {
		lock.lock(); defer { lock.unlock() }
		return followedHops.compactMap { $0 }
	}

	func urlSession(
		_ session: URLSession,
		task: URLSessionTask,
		willPerformHTTPRedirection response: HTTPURLResponse,
		newRequest request: URLRequest,
		completionHandler: @escaping (URLRequest?) -> Void
	) {
		guard followsRedirects else { return completionHandler(nil) }
		var followed = RedirectHeaders.preserving(from: task.originalRequest, onto: request)
		if let original = task.originalRequest {
			followed.cachePolicy = original.cachePolicy
			followed.timeoutInterval = original.timeoutInterval
		}
		lock.lock()
		followedHops.append(followed.url)
		lock.unlock()
		completionHandler(followed)
	}
}

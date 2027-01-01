import UIKit
import WebKit

@MainActor
final class ShareViewController: UIViewController {
	private static let sharedStore = TokenStore()
	private static let oauth = OAuthService(endpoints: AppConfig.serverEndpoints,
		store: sharedStore, nativeUserAgent: processNativeUserAgent(),
		recovery: NativeRefreshRecovery(endpoints: AppConfig.serverEndpoints, records: sharedStore.authRecords,
			configuration: .default, surface: .share, version: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown"))
	private let store = ShareViewController.sharedStore
	private let haptics = UINotificationFeedbackGenerator()

	private let status = ShareStatusCard()
	private var related: ShareRelatedLink?
	private lazy var api = ReadplaceAPI(
		baseURL: AppConfig.serverBaseURL,
		oauth: Self.oauth,
		nativeUserAgent: processNativeUserAgent(),
		sessionConfiguration: DiscoveryHTTPCache.configuration(containerURL: AppGroupContainer.entitled(appGroupId: TokenStore.resolvedAppGroupId)?.url),
		readStorefront: StorefrontCountryCode.current
	)
	private let backdropTap = UITapGestureRecognizer()
	private let hold = ShareSheetHold(holdSeconds: 3)
	private var chooser: ReadlistChoiceCard?
	private var fileCard: SendSharedFileCard?

	override func viewDidLoad() {
		super.viewDidLoad()
		setupUI()
		Task { await run() }
	}

	private func run() async {
		await Self.oauth.recordAuthEvent(.contextStarted)
		if !store.isLoggedIn { await Self.oauth.recordAuthEvent(.loginPromptShown, reason: .noCredentials) }
		haptics.prepare()
		let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
		if let file = ShareURLExtractor.sharedFile(in: items) { return await send(file) }
		status.setStatus(CatalogText.shareSheetSaving.text)
		let shared = await ShareURLExtractor.extract(from: extensionContext)

		let captor = LazyHTMLCaptor { [weak self] webView in self?.attachHidden(webView) }
		let group = TokenStore.resolvedAppGroupId
		let appGroup = AppGroupContainer.entitled(appGroupId: group)
		let saver = SaveSharedPage(
			store: store,
			api: api,
			captor: captor,
			jobs: appGroup.map { UploadJobStore(containerURL: $0.url) },
			unseenSave: appGroup.map { UnseenSave(containerURL: $0.url) },
			shareTarget: appGroup.map { ShareTarget.inSharedContainer($0, appGroupId: group) },
			readlistChooser: self
		)
		let sharedPdf: (() async -> Data?)? = shared?.pdfProvider.map { provider in
			{ await ShareURLExtractor.loadPDFData(provider) }
		}
		let settled = Task { [weak self] in
			let outcome = await saver.run(
				url: shared?.url,
				fallbackTitle: shared?.title,
				sharedPdf: sharedPdf,
				onNotice: { [weak self] messages in
					guard let self, !messages.isEmpty else { return }
					self.status.noticeLabel.text = messages.map(\.plainText).joined(separator: "\n")
					self.status.noticeLabel.isHidden = false
				},
				onSaved: { [weak self] _ in
					// The server has answered and the link is on it, so leaving now
					// costs nothing the reader was promised.
					self?.backdropTap.isEnabled = true
				},
				onRelated: { [weak self] in self?.related = $0 },
				onStillSaving: { [weak self] in
					guard let self, !self.status.spinner.isHidden else { return }
					self.status.setStatus(CatalogText.shareSheetStillSaving.text)
				}
			)
			self?.paint(outcome)
		}
		await hold.untilSettledAndRead(settled)
		extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
	}

	private func send(_ file: SharedFile) async {
		let group = TokenStore.resolvedAppGroupId
		guard let container = AppGroupContainer.entitled(appGroupId: group) else {
			preconditionFailure("App Group \(group) is required to save a shared file")
		}
		let parts = MediaUploadParts(container: container, appGroupId: group, api: api, oauth: Self.oauth)
		let sending = SendSharedFile(
			tokens: store,
			oauth: Self.oauth,
			store: parts.store,
			steps: parts.steps,
			now: Date.init,
			copyFile: { try FileManager.default.copyItem(at: $0, to: $1) },
			onState: { [weak self] in self?.paint($0) }
		)
		showFileCard(onCancel: sending.cancel)
		await hold.untilSettledAndRead(Task { await sending.run(file) })
		await sending.close()
		extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
	}

	@objc private func backdropTapped() {
		hold.end()
	}

	// MARK: - UI

	private func setupUI() {
		view.backgroundColor = UIColor.black.withAlphaComponent(0.35)

		backdropTap.addTarget(self, action: #selector(backdropTapped))
		backdropTap.delegate = self
		backdropTap.isEnabled = false
		view.addGestureRecognizer(backdropTap)

		status.mount(in: view)
		status.relatedButton.addTarget(self, action: #selector(openRelated), for: .touchUpInside)
		status.closeButton.addTarget(self, action: #selector(backdropTapped), for: .touchUpInside)
	}

	@objc private func openRelated() {
		guard let related else { return }
		let page = ShareRelatedPage(related: related, api: api)
		present(UINavigationController(rootViewController: page), animated: true)
	}

	/// The capture WKWebView must live in the hierarchy to lay out and run JS,
	/// but stays invisible and non-interactive behind the status card.
	private func attachHidden(_ webView: UIView) {
		webView.alpha = 0
		webView.isUserInteractionEnabled = false
		webView.frame = view.bounds
		view.insertSubview(webView, at: 0)
	}

	private func showFileCard(onCancel: @escaping () -> Void) {
		let built = SendSharedFileCard(
			onCancel: onCancel,
			onClose: { [weak self] in self?.hold.end() },
			announce: { UIAccessibility.post(notification: .announcement, argument: $0) }
		)
		built.view.frame = view.bounds
		built.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		view.addSubview(built.view)
		fileCard = built
	}

	private func paint(_ state: SendSharedFileState) {
		guard let shown = SendSharedFilePresentation(state) else { return hold.end() }
		fileCard?.show(shown)
		backdropTap.isEnabled = shown.canClose
		hold.waitsForDismissal = shown.staysUntilClosed
		if case .saved = state { haptics.notificationOccurred(.success) }
	}

	private func paint(_ outcome: SaveSharedOutcome) {
		status.paint(outcome, related: related)
		hold.waitsForDismissal = related != nil
		backdropTap.isEnabled = true

		switch outcome {
		case .saved, .savedAwaitingUpload: haptics.notificationOccurred(.success)
		default: break
		}
	}
}

extension ShareViewController: ReadlistChoosing {
	func choose(among drops: [SharedArticlesDrop]) async -> Set<Readlist> {
		status.card.isHidden = true
		return await withCheckedContinuation { (continuation: CheckedContinuation<Set<Readlist>, Never>) in
			let built = ReadlistChoiceCard(drops: drops) { [weak self] ticked in
				self?.dismissChooser()
				continuation.resume(returning: ticked)
			}
			built.view.frame = view.bounds
			built.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
			view.addSubview(built.view)
			chooser = built
		}
	}

	private func dismissChooser() {
		chooser?.view.removeFromSuperview()
		chooser = nil
		status.card.isHidden = false
		status.setStatus(CatalogText.shareSheetSaving.text)
	}
}

/// The card is the sheet's content, not its backdrop: a tap that lands on it is
/// not a request to leave.
extension ShareViewController: UIGestureRecognizerDelegate {
	func gestureRecognizer(
		_ gestureRecognizer: UIGestureRecognizer,
		shouldReceive touch: UITouch
	) -> Bool {
		let card = fileCard?.card ?? status.card
		return !card.frame.contains(touch.location(in: view))
	}
}

/// Builds the capture web view only when a capture is actually requested. A share
/// extension runs under a tight memory budget, so the logged-out / no-link guards
/// in `SaveSharedPage.run` must short-circuit before any WKWebView is allocated.
@MainActor
private final class LazyHTMLCaptor: HTMLCapturing {
	private let attach: (UIView) -> Void
	private var captor: HTMLCaptor?

	init(attach: @escaping (UIView) -> Void) {
		self.attach = attach
	}

	func capture(url: URL) async -> CapturedPage {
		let captor = HTMLCaptor()
		self.captor = captor
		attach(captor.webView)
		let capturing: HTMLCapturing = captor
		return await capturing.capture(url: url)
	}
}

/// The extension cannot open URLs through UIApplication. Mint cookies on tap
/// and isolate this authenticated page from the untrusted HTML capture.
@MainActor
private final class ShareRelatedPage: UIViewController, WKNavigationDelegate {
	private let related: ShareRelatedLink
	private let api: ReadplaceAPI
	private let loading = UIActivityIndicatorView(style: .medium)

	init(related: ShareRelatedLink, api: ReadplaceAPI) {
		self.related = related
		self.api = api
		super.init(nibName: nil, bundle: nil)
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func viewDidLoad() {
		super.viewDidLoad()
		title = related.title
		navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(close))
		view.backgroundColor = .brandSurface
		loading.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
		loading.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin]
		loading.startAnimating()
		view.addSubview(loading)
		Task {
			do {
				let cookies = try await api.bootstrapSession(action: related.session)
				let config = WKWebViewConfiguration()
				config.websiteDataStore = .nonPersistent()
				for cookie in cookies { await config.websiteDataStore.httpCookieStore.setCookie(cookie) }
				let web = WKWebView(frame: view.bounds, configuration: config)
				web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
				web.navigationDelegate = self
				view.insertSubview(web, belowSubview: loading)
				web.load(AppLanguage.page(related.url))
			} catch {
				showFailure()
			}
		}
	}

	@objc private func close() {
		dismiss(animated: true)
	}

	func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
		guard let target = navigationAction.request.url, related.permitsNavigation(to: target) else { return .cancel }
		return .allow
	}

	func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
		loading.stopAnimating()
	}

	func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
		showFailure()
	}

	func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
		showFailure()
	}

	private func showFailure() {
		loading.stopAnimating()
		let label = UILabel(frame: view.bounds.insetBy(dx: 24, dy: 0))
		label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		label.backgroundColor = .brandSurface
		label.numberOfLines = 0
		label.textAlignment = .center
		label.text = CatalogText.shareSheetOpenFailed.text
		view.addSubview(label)
	}
}

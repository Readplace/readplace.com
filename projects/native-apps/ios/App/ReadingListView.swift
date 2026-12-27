import OSLog
import SwiftUI
import UIKit

private let processingRefreshLogger = Logger(subsystem: "com.readplace.app", category: "processing-refresh")

struct ReadingListView: View {
	@ObservedObject var session: AppSession
	let onSignedOut: () -> Void
	let externalBrowser: ExternalBrowser
	@StateObject private var viewModel: ReadingListViewModel
	@ObservedObject private var mediaUploads = ReadplaceApp.mediaUploads
	@Environment(\.scenePhase) private var scenePhase

	@State private var showingAddInstructions = false
	/// A destructive affordance awaiting confirmation. A destructive control (e.g.
	/// `delete`) is irreversible, so it routes here for an explicit confirm before
	/// the invoke fires, rather than acting on the tap.
	@State private var pendingDestructive: PendingDestructive?
	@State private var showingDropExplanation = false
	@State private var captureAnchor = CaptureAnchor()

	private struct PendingDestructive: Identifiable {
		let affordance: Affordance
		var id: String { affordance.id }
	}

	init(session: AppSession, externalBrowser: ExternalBrowser, onSignedOut: @escaping () -> Void) {
		self.session = session
		self.externalBrowser = externalBrowser
		self.onSignedOut = onSignedOut
		let api = session.makeAPI()
		let group = TokenStore.resolvedAppGroupId
		guard let defaults = UserDefaults(suiteName: group) else {
			preconditionFailure("App Group \(group) is required for the reading list's readlist preferences")
		}
		guard let container = AppGroupContainer.entitled(appGroupId: group) else {
			preconditionFailure("App Group \(group) is required for the reading list's offline copies")
		}
		_viewModel = StateObject(wrappedValue: ReadingListViewModel(
			api: api,
			jobs: UploadJobStore.inSharedContainer(appGroupId: group),
			unseenSave: UnseenSave.inSharedContainer(appGroupId: group),
			shareTarget: ShareTarget.inSharedContainer(container, appGroupId: group),
			lastViewed: LastViewedReadlist(defaults: defaults),
			snapshot: OfflineReadlistSnapshot(container: container),
			manifest: OfflineDownloadManifest(container: container),
			backgroundTime: ApplicationBackgroundTime(application: .shared, taskName: "Download unread for offline reading"),
			automaticCaptureAttempts: AutomaticCaptureAttempts(defaults: defaults),
			reportAutomaticCaptureFailure: { failure in
				readerLogger.info("automatic capture failed: \(failure, privacy: .public)")
			},
			now: Date.init,
			pauseBeforeRefresh: { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) },
			reportProcessingRefreshFailure: { failure in
				processingRefreshLogger.info("row refresh failed: \(failure, privacy: .private)")
			},
			onSessionExpired: { [weak session] in session?.reconcileSession() }
		))
	}

	var body: some View {
		NavigationStack {
			VStack(spacing: 0) {
				if let readlist = viewModel.currentReadlistLabel {
					ReadlistHeader(
						label: readlist,
						description: viewModel.currentReadlistDescription,
						hint: viewModel.hint
					) { hint in Task { await openHint(hint) } }
				}
				if !viewModel.tabs.isEmpty {
					Picker(CatalogText.readingListFilter.text, selection: tabSelection) {
						ForEach(viewModel.tabs) { tab in
							Text(tab.label).tag(Optional(tab.id))
						}
					}
					.pickerStyle(.segmented)
					.padding(.horizontal, ListingPanelEdge.gutter)
					.padding(.bottom, 8)
				}
				if let progress = viewModel.offlineDownload {
					OfflineDownloadRow(
						state: .running(progress),
						onContinue: startOfflineDownload,
						onDismiss: { viewModel.cancelOfflineDownload() }
					)
				} else if let resume = viewModel.offlineDownloadResume {
					OfflineDownloadRow(
						state: .resumable(resume),
						onContinue: startOfflineDownload,
						onDismiss: { viewModel.dismissOfflineDownloadResume() }
					)
				}
				if let drop = viewModel.sharedArticlesDrop {
					sharedArticlesDropRow(drop)
				}
				content
			}
				.background(Color.brandSurface.ignoresSafeArea())
				.navigationBarTitleDisplayMode(.inline)
				.onChange(of: viewModel.homeStatus) { status in
					if let status { UIAccessibility.post(notification: .announcement, argument: status) }
				}
				.toolbar {
					ToolbarItem(placement: .navigationBarLeading) {
						Button(CatalogText.readingListSignOut.text) { Task { await signOut() } }
					}
					ToolbarItemGroup(placement: .navigationBarTrailing) {
						if viewModel.offersReadlistSwitching {
							Menu {
								Picker(CatalogText.readingListReadlistPicker.text, selection: readlistSelection) {
									ForEach(viewModel.readlistMenu) { item in
										Label(item.displayedLabel, systemImage: item.badgeSystemImage)
											.tag(Optional(item.href))
									}
								}
								if let action = viewModel.setHomeAction, let title = action.title {
									Divider()
									Button(title) { Task { await viewModel.invoke(action) } }
								}
							} label: {
								Image(systemName: "line.3.horizontal")
							}
							.accessibilityLabel(CatalogText.readingListReadlistsMenu.text)
						}
						if viewModel.offlineDownloadHref != nil {
							Button {
								startOfflineDownload()
							} label: {
								Image(systemName: "arrow.down.circle")
							}
							.disabled(viewModel.offlineDownload != nil)
							.tint(OfflineReading.downloadControlTint)
							.accessibilityLabel(CatalogText.readingListDownloadUnread.text)
						}
						ForEach(viewModel.collectionAffordances) { affordance in
							Button {
								dispatch(affordance)
							} label: {
								if affordance.presentation.showsTitle {
									Label(affordance.label, systemImage: affordance.presentation.systemImage)
										.labelStyle(.titleAndIcon)
								} else {
									Image(systemName: affordance.presentation.systemImage)
								}
							}
							.tint(affordance.presentation.tint)
							.accessibilityLabel(affordance.label)
						}
					}
				}
				.background(CaptureAnchorView(anchor: captureAnchor))
				.preferredColorScheme(AppearancePresentation.colorScheme(for: viewModel.appearance))
				.refreshable { await viewModel.refresh() }
				.task {
					await viewModel.loadIfNeeded()
					mediaUploads.look()
					await drainStagedUploads()
				}
				// Every return to `.active` re-reads, including transient `.inactive`
				// dips (Control Center, the notification shade): a share sheet can
				// land a save without the scene ever backgrounding, and the deliberate
				// trade is a cheap shallow re-read over a stale list.
				.onChange(of: scenePhase) { newPhase in
					guard newPhase == .active else { return viewModel.handleBackground() }
					Task { await viewModel.handleForeground() }
					mediaUploads.look()
					Task { await drainStagedUploads() }
				}
				.onChange(of: mediaUploads.savedCount) { _ in
					Task { await viewModel.handleForeground() }
				}
				// `onDismiss` (not the sheet's own close callbacks) carries the probe:
				// it fires on every dismissal path, including an interactive swipe-down
				// that never runs `onClose`, so a session killed inside the sheet (the
				// account page's delete-account flow) is always discovered on close.
				.sheet(item: $viewModel.readerPresentation, onDismiss: {
					Task { await viewModel.handleWebSheetDismissal() }
				}) { presentation in
					ReaderSheet(
						presentation: presentation,
						mintSession: { await viewModel.mintReaderSession() },
						mintHandoff: { try await viewModel.mintBrowserHandoff() },
						onMarkedRead: {
							Task { await viewModel.readerStatusChanged() }
							viewModel.readerPresentation = nil
						},
						onStatusChanged: {
							Task { await viewModel.readerStatusChanged() }
						},
						onCaptureBlocked: { captor in
							await viewModel.captureBlockedArticle(with: captor)
						},
						claimAutomaticCapture: { viewModel.claimAutomaticCapture() },
						onCaptureAvailable: { captor in
							await viewModel.captureArticleAutomatically(with: captor)
						},
						onClose: { viewModel.readerPresentation = nil },
						// The account is gone, so the server-side revoke `logout()` performs
						// would only 401: drop the local credentials instead. The dismissal
						// probe above may still fire and is idempotent — it 401s on the dead
						// session and funnels into this same sign-out.
						onLogout: {
							viewModel.readerPresentation = nil
							viewModel.cancelOfflineDownload()
							session.forceLogout()
						}
					)
					.id(presentation.id)
				}
				.sheet(isPresented: $showingAddInstructions) {
					// Edge-to-edge like the reader/account sheet: the help page is now
					// chromeless and renders its own back link, so it owns the full sheet.
					AddLinkInstructionsView(
						helpURL: viewModel.addLinksHelpURL,
						onClose: { showingAddInstructions = false }
					)
					.ignoresSafeArea()
				}
				.confirmationDialog(
					pendingDestructive?.affordance.label ?? CatalogText.readingListDestructiveConfirmFallbackTitle.text,
					isPresented: Binding(
						get: { pendingDestructive != nil },
						set: { if !$0 { pendingDestructive = nil } }
					),
					titleVisibility: .visible,
					presenting: pendingDestructive
				) { pending in
					Button(pending.affordance.label, role: .destructive) {
						confirmDestructive(pending)
					}
					Button(CatalogText.readingListDestructiveConfirmCancel.text, role: .cancel) { pendingDestructive = nil }
				} message: { _ in
					Text(CatalogText.readingListDestructiveConfirmMessage.text)
				}
				.alert(
					"",
					isPresented: $showingDropExplanation,
					presenting: viewModel.sharedArticlesDrop.flatMap(SharedArticlesDropPresentation.explanation(for:))
				) { _ in
					Button(CatalogText.readingListDropExplanationOk.text) {}
				} message: { explanation in
					Text(explanation)
				}
		}
	}

	private var tabSelection: Binding<String?> {
		Binding(
			get: { viewModel.selectedTabHref },
			set: { if let href = $0 { Task { await viewModel.select(tabHref: href) } } }
		)
	}

	private var readlistSelection: Binding<String?> {
		Binding(
			get: { viewModel.selectedReadlistHref },
			set: { if let href = $0 { Task { await viewModel.select(readlistHref: href) } } }
		)
	}

	private func startOfflineDownload() {
		viewModel.downloadUnreadOffline(
			with: (0..<DownloadUnreadOffline.concurrentArticles).map { _ in WindowReaderPrefetcher(anchor: captureAnchor) }
		)
	}

	private func sharedArticlesDropRow(_ drop: SharedArticlesDrop) -> some View {
		Button {
			if let readlist = drop.choice {
				viewModel.toggleSharedArticlesDrop(into: readlist)
			} else {
				showingDropExplanation = true
			}
		} label: {
			HStack(spacing: 10) {
				Image(systemName: SharedArticlesDropPresentation.boxSystemImage(for: drop))
					.font(.system(size: 18, weight: .regular))
					.foregroundStyle(SharedArticlesDropPresentation.boxTint(for: drop))
				Text(SharedArticlesDropPresentation.title(for: drop))
					.font(.footnote)
					.foregroundStyle(SharedArticlesDropPresentation.titleTint(for: drop))
				Spacer(minLength: 0)
				if let lock = SharedArticlesDropPresentation.lockSystemImage(for: drop) {
					Image(systemName: lock)
						.font(.system(size: 12, weight: .regular))
						.foregroundStyle(SharedArticlesDropPresentation.titleTint(for: drop))
				}
			}
			.padding(.horizontal, 12)
			.padding(.vertical, 10)
			.frame(maxWidth: .infinity)
			.background(
				RoundedRectangle(cornerRadius: 10, style: .continuous)
					.fill(Color.brandSurfaceSubtle)
			)
			.overlay(
				RoundedRectangle(cornerRadius: 10, style: .continuous)
					.stroke(
						SharedArticlesDropPresentation.boxTint(for: drop)
							.opacity(SharedArticlesDropPresentation.borderOpacity(for: drop)),
						lineWidth: 1
					)
			)
			.contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
		}
		.buttonStyle(.plain)
		.padding(.horizontal, ListingPanelEdge.gutter)
		.padding(.bottom, 8)
		.accessibilityLabel(SharedArticlesDropPresentation.title(for: drop))
		.accessibilityAddTraits(SharedArticlesDropPresentation.accessibilityTraits(for: drop))
	}

	@MainActor
	func openHint(_ hint: ReadlistHint) async {
		await openURLWithHandoff(hint.url, browser: externalBrowser, mint: { try await viewModel.mintBrowserHandoff() })
	}

	@MainActor
	func signOut() async {
		await viewModel.stopOfflineDownload()
		await session.logout()
		onSignedOut()
	}

	@MainActor
	private func drainStagedUploads() async {
		await viewModel.drainStagedUploads(with: WindowHTMLCaptor(anchor: captureAnchor))
	}

	/// Routes a tapped collection control to the side effect its advertised
	/// invocation calls for. The decision itself is pure (`ToolbarRoute.route`),
	/// including which sheet a control presents; this only performs the resulting
	/// effect, so the routing is unit-testable without a view.
	private func dispatch(_ affordance: Affordance) {
		switch ToolbarRoute.route(for: affordance) {
		case .presentAddLinksHelp:
			showingAddInstructions = true
		case let .open(link):
			viewModel.open(link: link)
		case let .invoke(action):
			// A destructive collection control is irreversible, so route it through
			// the same confirmation the row controls use — keyed on `isDestructive`,
			// never on the action name — and only invoke once the user confirms. The
			// confirm gate lives here rather than in `ToolbarRoute.route` so routing
			// stays name-agnostic.
			if affordance.presentation.isDestructive {
				pendingDestructive = PendingDestructive(affordance: affordance)
			} else {
				Task { await viewModel.invoke(action) }
			}
		}
	}

	/// Performs a confirmed destructive affordance.
	private func confirmDestructive(_ pending: PendingDestructive) {
		defer { pendingDestructive = nil }
		guard let action = pending.affordance.action else { return }
		Task { await viewModel.invoke(action) }
	}

	@ViewBuilder
	private var content: some View {
		ZStack {
			if viewModel.isLoading && viewModel.articles.isEmpty {
				ProgressView()
			} else if viewModel.articles.isEmpty {
				ReadingListEmptyState(isOffline: viewModel.isOffline)
			} else {
				list
			}
		}
		.frame(maxWidth: .infinity, maxHeight: .infinity)
		.background(Color.brandSurface.ignoresSafeArea())
		.safeAreaInset(edge: .bottom) {
			VStack(spacing: 0) {
				MediaUploadsStrip(uploads: mediaUploads.uploads) { mediaUploads.answer($0, on: $1) }
				if let status = viewModel.homeStatus {
					Text(status)
						.font(.footnote)
				}
				if !viewModel.messages.isEmpty {
					ListBanner(
						text: viewModel.messages.map(\.plainText).joined(separator: "\n"),
						tone: viewModel.messages.contains { $0.kind == .error } ? .error : .warning
					) { viewModel.messages = [] }
				} else if let errorText = viewModel.errorText {
					ListBanner(text: errorText, tone: BannerTone(errorText: errorText)) { viewModel.errorText = nil }
				} else if let warningText = viewModel.warningText {
					ListBanner(text: warningText, tone: .warning) { viewModel.warningText = nil }
				}
				if let contentBannerText = viewModel.contentBannerText {
					ListBanner(text: contentBannerText, tone: .offline) { viewModel.contentBannerText = nil }
				}
			}
		}
	}

	private var list: some View {
		List {
			ForEach(viewModel.articles) { article in
				ArticleRow(
					article: article,
					edge: ListingPanelEdge(of: article, in: viewModel.articles),
					isAvailableOffline: viewModel.isAvailableOffline(article),
					processingReceivedAt: viewModel.processingReceivedAt[article.id]
				)
					.contentShape(Rectangle())
					.onTapGesture {
						viewModel.openReader(for: article)
					}
					.swipeActions(edge: .trailing, allowsFullSwipe: article.fullSwipeControl != nil) {
						ForEach(article.rowControls) { affordance in
							itemControl(affordance)
						}
					}
					.accessibilityActions {
						ForEach(article.rowControls) { affordance in
							Button(affordance.label) { activate(affordance) }
						}
					}
			}

			if viewModel.hasMore {
				HStack {
					Spacer()
					ProgressView()
					Spacer()
				}
				.listRowSeparator(.hidden)
				.listRowBackground(Color.clear)
				.onAppear { Task { await viewModel.loadMore() } }
			}
		}
		.listStyle(.plain)
		.scrollContentBackground(.hidden)
	}

	/// One per-item swipe control, rendered from an advertised affordance. The label
	/// is the server's `title`; the icon, tint and destructive role are derived
	/// client-side from the affordance's wire token. A destructive control routes
	/// through a confirmation before invoking, which guards the irreversible
	/// `delete`. Every rendered control resolves to an effect in `activate` — an
	/// action invokes, a link opens — so none silently no-ops.
	private func itemControl(_ affordance: Affordance) -> some View {
		Button(role: affordance.presentation.isDestructive ? .destructive : nil) {
			activate(affordance)
		} label: {
			Label(affordance.label, systemImage: affordance.presentation.systemImage)
		}
		.tint(affordance.presentation.tint)
	}

	/// Routes an item control to its effect: a navigable link opens in the web view
	/// (the same effect the toolbar gives a link), a destructive action awaits an
	/// explicit confirmation (its invoke is irreversible), and any other action
	/// invokes immediately through the view model's generic invoker. Which actions
	/// are destructive is a client-side presentation decision, not a name check. Every
	/// rendered item control resolves to an effect — a link-only affordance is opened,
	/// not silently dropped.
	private func activate(_ affordance: Affordance) {
		switch ItemRoute.route(for: affordance) {
		case let .open(link):
			viewModel.open(link: link)
		case .confirmDestructive:
			pendingDestructive = PendingDestructive(affordance: affordance)
		case let .invoke(action):
			Task { await viewModel.invoke(action) }
		}
	}

}

struct ReadingListEmptyState: View {
	let isOffline: Bool

	var body: some View {
		VStack(spacing: 12) {
			Image(systemName: isOffline ? "wifi.slash" : "tray")
				.font(.system(size: 44))
				.foregroundStyle(Color.brandTextSecondary)
			if isOffline {
				Text(OfflineReading.emptyListText)
					.font(.headline)
					.foregroundStyle(Color.brandTextPrimary)
					.multilineTextAlignment(.center)
			} else {
				Text(CatalogText.readingListEmptyTitle.text)
					.font(.headline)
					.foregroundStyle(Color.brandTextPrimary)
				Text(CatalogText.readingListEmptyBody.text)
					.font(.subheadline)
					.foregroundStyle(Color.brandTextSecondary)
					.multilineTextAlignment(.center)
			}
		}
		.padding(40)
	}
}

struct ListBannerAction {
	let label: String
	let perform: () -> Void
	let dismissLabel: String
}

struct ListBanner: View {
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize

	let text: String
	let tone: BannerTone
	var action: ListBannerAction? = nil
	let onDismiss: () -> Void

	var body: some View {
		content
			.padding(12)
			.background(tone.fill, in: RoundedRectangle(cornerRadius: 10))
			.padding()
			.background(tone.backdrop.ignoresSafeArea())
	}

	@ViewBuilder private var content: some View {
		if let action {
			actionLayout {
				Text(text)
					.font(.footnote)
					.foregroundStyle(tone.ink)
					.fixedSize(horizontal: false, vertical: true)
					.frame(maxWidth: .infinity, alignment: .leading)
				buttons(for: action)
			}
		} else {
			HStack {
				Text(text).font(.footnote).foregroundStyle(tone.ink)
				Spacer()
				Button(action: onDismiss) { Image(systemName: "xmark.circle.fill").foregroundStyle(tone.ink) }
			}
		}
	}

	private var actionLayout: AnyLayout {
		dynamicTypeSize.isAccessibilitySize
			? AnyLayout(VStackLayout(alignment: .trailing))
			: AnyLayout(HStackLayout())
	}

	private func buttons(for action: ListBannerAction) -> some View {
		HStack {
			Button(action: action.perform) {
				Text(action.label)
					.font(.footnote.weight(.semibold))
					.foregroundStyle(tone.ink)
					.frame(minWidth: 44, minHeight: 44)
					.contentShape(Rectangle())
			}
			.buttonStyle(.borderless)
			Button(action: onDismiss) {
				Image(systemName: "xmark.circle.fill")
					.foregroundStyle(tone.ink)
					.frame(minWidth: 44, minHeight: 44)
					.contentShape(Rectangle())
			}
			.buttonStyle(.borderless)
			.accessibilityLabel(action.dismissLabel)
		}
	}
}

struct OfflineDownloadRow: View {
	enum State {
		case running(OfflineDownloadProgress)
		case resumable(OfflineDownloadRun)
	}

	let state: State
	let onContinue: () -> Void
	let onDismiss: () -> Void

	var body: some View {
		HStack(spacing: 12) {
			ProgressView(value: fraction) {
				Text(label)
					.font(.footnote)
					.foregroundStyle(Color.brandTextSecondary)
			}
			.progressViewStyle(.linear)
			if case .resumable = state {
				Button(CatalogText.offlineDownloadContinue.text, action: onContinue)
					.font(.footnote.weight(.semibold))
					.buttonStyle(.borderless)
					.frame(minHeight: 44)
			}
			Button(action: onDismiss) {
				Image(systemName: "xmark.circle.fill")
					.foregroundStyle(Color.brandTextSecondary)
					.frame(minWidth: 44, minHeight: 44)
					.contentShape(Rectangle())
			}
			.accessibilityLabel(dismissLabel)
		}
		.padding(.horizontal, ListingPanelEdge.gutter)
		.padding(.bottom, 8)
	}

	private var label: String {
		switch state {
		case .running(let progress): return progress.label
		case .resumable(let run): return run.resumeLabel
		}
	}

	private var fraction: Double {
		switch state {
		case .running(let progress): return progress.fraction
		case .resumable(let run): return run.fraction
		}
	}

	private var dismissLabel: String {
		switch state {
		case .running: return CatalogText.offlineDownloadCancel.text
		case .resumable: return CatalogText.offlineDownloadDismiss.text
		}
	}
}

struct ReadlistHeader: View {
	static let nameTraits: AccessibilityTraits = .isHeader

	let label: String
	let description: String?
	let hint: ReadlistHint?
	let open: (ReadlistHint) -> Void

	var body: some View {
		VStack(alignment: .leading, spacing: 4) {
			Text(label)
				.font(.largeTitle.bold())
				.foregroundStyle(Color.brandTextPrimary)
				.lineLimit(2)
				.accessibilityAddTraits(Self.nameTraits)
			if let description {
				Text(description)
					.font(.subheadline)
					.foregroundStyle(Color.brandTextSecondary)
			}
			if let hint {
				Text(hint.text)
					.font(.footnote)
					.foregroundStyle(Color.brandTextSecondary)
				Button(hint.linkLabel) { open(hint) }
					.font(.footnote)
					.foregroundStyle(Color.brandAppTint)
					.accessibilityAddTraits(.isLink)
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.padding(.horizontal, ListingPanelEdge.gutter)
		.padding(.top, 8)
		.padding(.bottom, 12)
	}
}

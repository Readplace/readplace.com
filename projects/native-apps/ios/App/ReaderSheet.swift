import OSLog
import SwiftUI

let readerLogger = Logger(subsystem: "com.readplace.app", category: "reader")

/// The reader sheet's content. It opens immediately on tap and shows a skeleton
/// of the article while the cookie session is minted from the bearer, then swaps
/// in the authenticated web view. If the bootstrap fails it shows a standard
/// "couldn't open" view rather than a blank page. Splitting the wait out of the
/// tap keeps tapping a row instantly responsive, like following a link.
struct ReaderSheet: View {
	let presentation: ReaderPresentation
	let mintSession: () async -> ReaderSessionMint
	let mintHandoff: () async throws -> String
	let onMarkedRead: () -> Void
	let onStatusChanged: () -> Void
	let onCaptureBlocked: (HTMLCapturing) async -> CaptureEnding
	let claimAutomaticCapture: () -> Bool
	let onCaptureAvailable: (HTMLCapturing) async -> CaptureEnding
	let onClose: () -> Void
	let onLogout: () -> Void

	@State private var bootstrap = ReaderBootstrap.loading
	@State private var loadPhase: ReaderLoadPhase = .loading
	@State private var fellBackToCache = false
	@State private var reopenedFromCache = false

	var body: some View {
		Group {
			switch bootstrap {
			case .ready(let cookies):
				reader(cookies: cookies)
			case .offline:
				reader(cookies: [])
			case .unavailable:
				ReaderUnavailableView(onClose: onClose)
			case .loading:
				ReaderSkeletonView()
			}
		}
		.tint(.brandAppTint)
		.background(Color.brandSurface.ignoresSafeArea())
		.task {
			guard case .loading = bootstrap else { return }
			bootstrap = ReaderBootstrap(after: await mintSession())
		}
	}

	/// The web view with its loading chrome layered over it: the skeleton keeps
	/// covering the page from the tap through the real page load (not just the
	/// session mint), lifting the moment content paints, while a thin progress bar
	/// tracks the web view's actual `estimatedProgress`. The web view alone ignores
	/// the safe area so the article paints edge-to-edge while the bar stays clear of
	/// the status bar.
	@ViewBuilder
	private func reader(cookies: [HTTPCookie]) -> some View {
		let overlay = ReaderLoad.overlay(for: loadPhase)
		VStack(spacing: 0) {
			if bootstrap.showsOfflineBanner(fellBackToCache: fellBackToCache) {
				ReaderOfflineBanner(text: OfflineReading.bannerText)
			}
			if let contentBannerText = bootstrap.contentBannerText(
				fellBackToCache: fellBackToCache, contentState: presentation.contentState
			) {
				ReaderOfflineBanner(text: contentBannerText)
			}
			ZStack(alignment: .top) {
				ReaderWebView(
					url: presentation.readerURL,
					cookies: cookies,
					cachePolicy: bootstrap.cachePolicy(reopenedFromCache: reopenedFromCache),
					onOffline: { fellBackToCache = true },
					onReopenFromCache: {
						fellBackToCache = true
						loadPhase = .loading
						reopenedFromCache = true
					},
					logger: readerLogger,
					onMarkedRead: onMarkedRead,
					onStatusChanged: onStatusChanged,
					onCaptureBlocked: onCaptureBlocked,
					claimAutomaticCapture: claimAutomaticCapture,
					onCaptureAvailable: onCaptureAvailable,
					onClose: onClose,
					onLogout: onLogout,
					externalBrowser: .system,
					mintHandoff: mintHandoff,
					onLoadPhaseChange: { loadPhase = $0 }
				)
				.id(reopenedFromCache)
				.ignoresSafeArea()

				if loadPhase == .failed {
					ReaderUnavailableView(onClose: onClose)
						.transition(.opacity)
				}
				if overlay.showsSkeleton {
					ReaderSkeletonView()
						.transition(.opacity)
				}
				if overlay.showsProgressBar {
					ReaderLoadingBar(progress: overlay.progress)
						.transition(.opacity)
				}
			}
			.animation(.easeOut(duration: 0.3), value: overlay.showsSkeleton)
			.animation(.easeOut(duration: 0.35), value: overlay.showsProgressBar)
			.animation(.easeOut(duration: 0.3), value: loadPhase == .failed)
		}
	}
}

/// A slim determinate bar pinned to the top of the reader, filled to the web
/// view's real `estimatedProgress` so a slow article shows measurable movement
/// instead of a blank wait. The native linear `ProgressView` owns its own fill, so
/// it starts empty and grows from the left — no first-frame flash to full width
/// that a custom `GeometryReader` fill inherits from the sheet's present animation.
/// Amber (via the sheet tint) because it is chrome; the reading surface stays
/// neutral. Hidden from accessibility — the skeleton already announces the load.
private struct ReaderLoadingBar: View {
	let progress: Double

	var body: some View {
		ProgressView(value: min(max(progress, 0), 1))
			.progressViewStyle(.linear)
			.accessibilityHidden(true)
	}
}

private struct ReaderOfflineBanner: View {
	let text: String

	var body: some View {
		HStack {
			Text(text).font(.footnote).foregroundStyle(BannerTone.offline.ink)
			Spacer()
		}
		.padding(12)
		.background(BannerTone.offline.fill, in: RoundedRectangle(cornerRadius: 10))
		.padding()
	}
}

/// A placeholder that previews the reader's shape (title, byline, body lines)
/// while it loads. A gradient sweep signals ongoing work without the content-free
/// spin of a `ProgressView`, mirroring the web's loading skeleton; the sweep is
/// dropped under Reduce Motion, leaving the static gray shape. The neutral fill
/// keeps the reading surface free of brand colour — the amber lives in the bar.
private struct ReaderSkeletonView: View {
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var sweep = false

	var body: some View {
		VStack(alignment: .leading, spacing: 14) {
			bar(nil, 30)
			bar(160, 16)
			VStack(alignment: .leading, spacing: 10) {
				ForEach(0..<7, id: \.self) { _ in bar(nil, 12) }
				bar(200, 12)
			}
			.padding(.top, 10)
			Spacer()
		}
		.padding(24)
		.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
		.background(Color.brandSurface)
		.onAppear { sweep = true }
		.accessibilityElement()
		.accessibilityLabel(CatalogText.readerOpening.text)
	}

	private func bar(_ width: CGFloat?, _ height: CGFloat) -> some View {
		RoundedRectangle(cornerRadius: 6)
			.fill(Color.brandBorder)
			.frame(maxWidth: width ?? .infinity, alignment: .leading)
			.frame(height: height)
			.overlay(shimmer)
			.clipShape(RoundedRectangle(cornerRadius: 6))
	}

	/// A translucent highlight band swept left-to-right across each bar. Removed
	/// entirely (not just paused) under Reduce Motion so no animation is scheduled.
	@ViewBuilder
	private var shimmer: some View {
		if !reduceMotion {
			GeometryReader { geometry in
				let width = geometry.size.width
				LinearGradient(
					colors: [.clear, Color.white.opacity(0.35), .clear],
					startPoint: .leading,
					endPoint: .trailing
				)
				.frame(width: width)
				.offset(x: sweep ? width : -width)
				.animation(.linear(duration: 1.3).repeatForever(autoreverses: false), value: sweep)
			}
		}
	}
}

/// The standard view shown when the reader can't be opened (the session couldn't
/// be minted, or the server returned nothing the client can show). Gives the user
/// a way out instead of a blank sheet.
private struct ReaderUnavailableView: View {
	let onClose: () -> Void

	var body: some View {
		VStack(spacing: 12) {
			Image(systemName: "wifi.slash")
				.font(.system(size: 40))
				.foregroundStyle(Color.brandTextSecondary)
			Text(CatalogText.readerOpenFailedTitle.text)
				.font(.headline)
				.foregroundStyle(Color.brandTextPrimary)
			Text(CatalogText.readerOpenFailedBody.text)
				.font(.subheadline)
				.foregroundStyle(Color.brandTextSecondary)
				.multilineTextAlignment(.center)
			Button(CatalogText.readerOpenFailedClose.text, action: onClose)
				.buttonStyle(.borderedProminent)
				.tint(.brandPrimaryFill)
				.padding(.top, 4)
		}
		.padding(40)
		.frame(maxWidth: .infinity, maxHeight: .infinity)
		// Opaque so that, layered over a failed page load, the broken page does not
		// show through; a no-op against the sheet's own background when shown alone.
		.background(Color.brandSurface)
	}
}

struct ListenBar: View {
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize

	let presentation: ListenBarPresentation
	let pageLabel: String?
	let onBack: () -> Void
	let onPlayOrPause: () -> Void
	let onForward: () -> Void
	let onClose: () -> Void

	var body: some View {
		switch presentation {
		case let .controls(words, middle, canSkip):
			controls(words: words, middle: middle, canSkip: canSkip)
		case let .failure(words):
			ListBanner(
				text: words,
				tone: .error,
				action: ListBannerAction(
					label: CatalogText.listenTryAgain.text,
					perform: onPlayOrPause,
					dismissLabel: CatalogText.listenDismiss.text
				),
				onDismiss: onClose
			)
		}
	}

	private func controls(words: String, middle: ListenBarPresentation.Middle, canSkip: Bool) -> some View {
		layout {
			VStack(alignment: .leading, spacing: 0) {
				Text(words)
				if let pageLabel {
					Text(pageLabel)
				}
			}
			.font(.footnote)
			.foregroundStyle(Color.brandTextSecondary)
			.fixedSize(horizontal: false, vertical: true)
			.frame(maxWidth: .infinity, alignment: .leading)
			HStack(spacing: 0) {
				button("backward.end.fill", label: CatalogText.listenBack.text, action: onBack)
					.disabled(!canSkip)
					.opacity(canSkip ? 1 : 0.5)
				button(
					middle == .pause ? "pause.fill" : "play.fill",
					label: middle.label,
					action: onPlayOrPause
				)
				button("forward.end.fill", label: CatalogText.listenForward.text, action: onForward)
					.disabled(!canSkip)
					.opacity(canSkip ? 1 : 0.5)
				button("xmark.circle.fill", label: CatalogText.listenClose.text, color: .brandTextSecondary, action: onClose)
					.padding(.leading, 8)
			}
		}
		.padding(.leading, 16)
		.padding([.top, .trailing, .bottom], 4)
		.overlay(alignment: .top) {
			Color.brandBorder.frame(height: 1)
		}
	}

	private var layout: AnyLayout {
		dynamicTypeSize.isAccessibilitySize
			? AnyLayout(VStackLayout(alignment: .trailing, spacing: 10))
			: AnyLayout(HStackLayout(spacing: 10))
	}

	private func button(
		_ symbol: String,
		label: String,
		color: Color = .brandTextPrimary,
		action: @escaping () -> Void
	) -> some View {
		Button(action: action) {
			Image(systemName: symbol)
				.font(.system(size: 20))
				.foregroundStyle(color)
				.frame(width: 44, height: 44)
				.contentShape(Rectangle())
		}
		.buttonStyle(SymbolButtonStyle())
		.accessibilityLabel(label)
	}

	private struct SymbolButtonStyle: ButtonStyle {
		func makeBody(configuration: Configuration) -> some View {
			configuration.label.opacity(configuration.isPressed ? 0.5 : 1)
		}
	}
}

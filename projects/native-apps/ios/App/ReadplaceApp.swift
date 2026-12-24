import SwiftUI
import UIKit

@main
struct ReadplaceApp: App {
	@MainActor static let session = makeSession()
	@MainActor static let mediaUploads = makeMediaUploads()

	@UIApplicationDelegateAdaptor(BackgroundSessionAppDelegate.self) private var backgroundSessions
	@StateObject private var session: AppSession
	@StateObject private var ageGate: AgeGate

	init() {
		_session = StateObject(wrappedValue: ReadplaceApp.session)
		_ageGate = StateObject(wrappedValue: AgeGate(session: ReadplaceApp.session))
	}

	@MainActor
	private static func makeSession() -> AppSession {
		let store = TokenStore()
		let configuration = readlistCachingConfiguration()
		let recovery = NativeRefreshRecovery(endpoints: AppConfig.serverEndpoints, records: store.authRecords,
			configuration: configuration, surface: .app, version: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown")
		Task { await recovery.record(.contextStarted); await recovery.flush() }
		return AppSession(store: store, nativeUserAgent: processNativeUserAgent(), sessionConfiguration: configuration,
			readStorefront: StorefrontCountryCode.current, recovery: recovery)
	}

	@MainActor
	private static func makeMediaUploads() -> ResumeMediaUploads {
		let group = TokenStore.resolvedAppGroupId
		guard let container = AppGroupContainer.entitled(appGroupId: group) else {
			preconditionFailure("App Group \(group) is required to finish a shared file's upload")
		}
		return ResumeMediaUploads(
			parts: MediaUploadParts(container: container, appGroupId: group, api: session.makeAPI(), oauth: session.makeOAuth()),
			oauth: session.makeOAuth(),
			now: Date.init,
			sleep: MediaUploadParts.sleep,
			makeBackgroundTime: { ApplicationBackgroundTime(application: .shared, taskName: "Finish saving a shared file") }
		)
	}

	var body: some Scene {
		WindowGroup {
			RootView(launchedLoggedIn: session.isLoggedIn, ageGate: ageGate)
				.environmentObject(session)
		}
	}

	private static func readlistCachingConfiguration() -> URLSessionConfiguration {
		let group = TokenStore.resolvedAppGroupId
		guard let container = AppGroupContainer.entitled(appGroupId: group) else {
			preconditionFailure("App Group \(group) is required for the reading list's offline copy")
		}
		return ReadlistHTTPCache.configuration(in: container)
	}
}

struct RootView: View {
	@EnvironmentObject private var session: AppSession
	@ObservedObject var ageGate: AgeGate
	@State private var authErrorText: String?
	@Environment(\.scenePhase) private var scenePhase
	@StateObject private var intro: LaunchIntroModel
	@StateObject private var sloganRotation = SloganRotation(
		fallback: AppConfig.fallbackSlogan,
		seed: UInt64.random(in: .min ... .max),
		intervalNanoseconds: 12_000_000_000,
		startedAt: Date()
	)

	init(launchedLoggedIn: Bool, ageGate: AgeGate) {
		self.ageGate = ageGate
		_intro = StateObject(wrappedValue: makeLaunchIntroModel(reduceMotion: UIAccessibility.isReduceMotionEnabled, isLoggedIn: launchedLoggedIn))
	}

	var body: some View {
		Group {
			if let refusalText = ageGate.refusalText {
				AgeRefusalView(text: refusalText)
			} else if session.isLoggedIn {
				ReadingListView(session: session, externalBrowser: .system, onSignedOut: { intro.replay() })
			} else {
				LoginView(
					session: session,
					authErrorText: $authErrorText,
					makeFlow: makeWebAuthFlow(session:),
					slogans: session.makeSloganSource(),
					intro: intro,
					rotation: sloganRotation
				)
				.disabled(ageGate.isChecking)
			}
		}
		.tint(.brandAppTint)
		.overlay(LaunchIntroOverlayView(model: intro))
		.modifier(AgeGateReading(gate: ageGate))
		.onChange(of: session.isLoggedIn) { isLoggedIn in
			intro.sync(isLoggedIn: isLoggedIn, isForeground: scenePhase == .active)
		}
		.onChange(of: scenePhase) { phase in
			intro.sync(isLoggedIn: session.isLoggedIn, isForeground: phase == .active)
			guard phase == .active else { return }
			Task { await ageGate.retryReport() }
		}
	}
}

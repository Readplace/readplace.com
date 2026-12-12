import SwiftUI
import UIKit

struct LoginView: View {
	let session: AppSession
	/// Owned by `RootView`, the app's auth-state root, so a failed Login or Sign up
	/// message outlives any remount of this screen.
	@Binding var authErrorText: String?
	/// Injected so the composition point wires the live auth-session flow and tests
	/// capture the started request; there is deliberately no internal default.
	let makeFlow: @MainActor (AppSession) -> WebAuthFlow
	/// Injected for the same reason as `makeFlow`: the composition point wires the
	/// live fetch and tests answer without a network.
	let slogans: SloganSource
	@ObservedObject var intro: LaunchIntroModel
	@ObservedObject var rotation: SloganRotation
	@Environment(\.scenePhase) private var scenePhase
	@Environment(\.accessibilityReduceMotion) private var reduceMotion
	@State private var landmarks: [LoginLandmark: CGRect] = [:]
	/// Disables both buttons while an auth sheet is up, so a second tap can't
	/// start a competing session (whose `start()` would be refused and surface a
	/// spurious error under the live sheet).
	@State private var isAuthenticating = false

	var body: some View {
		NavigationStack {
			GeometryReader { geo in
				ZStack {
					Color.clear
						.contentShape(Rectangle())
						.onTapGesture { toggleMute() }

					SloganCometsView(
						handoff: rotation.handoff,
						clock: rotation.clock,
						seed: rotation.seed,
						landmarks: landmarks,
						screenSize: UIScreen.main.bounds.size,
						paused: paused,
						reduceMotion: reduceMotion
					)

					VStack(spacing: 28) {
						CosmicWavesView(
							zone: .aboveBrand,
							seed: rotation.seed,
							clock: $rotation.clock,
							visits: skyVisits(handoff: rotation.handoff, landmarks: landmarks)
						)
							.frame(height: topGap(geo))
							.loginLandmark(.sky)

						VStack(spacing: 10) {
							brandMark
							(Text("Read") + Text("place").foregroundColor(Color(uiColor: LoginInk.wordmarkTail)))
								.font(.largeTitle.bold())
								.allowsHitTesting(false)
							subtitle
						}

						VStack(spacing: 14) {
							Button {
								Task { await startLogin() }
							} label: {
								Label(CatalogText.loginLogIn.text, systemImage: "rectangle.portrait.and.arrow.right")
									.font(.headline)
									.frame(maxWidth: .infinity)
									.padding(.vertical, 14)
							}
							.buttonStyle(.borderedProminent)
							.tint(.brandPrimaryFill)

							Button {
								Task { await startSignup() }
							} label: {
								Label(CatalogText.loginSignUp.text, systemImage: "person.badge.plus")
									.font(.headline)
									.foregroundStyle(Color(uiColor: LoginInk.signUpLabel))
									.frame(maxWidth: .infinity)
									.padding(.vertical, 14)
							}
							.buttonStyle(.bordered)
							.tint(Color(uiColor: LoginInk.signUpTint))
						}
						.disabled(isAuthenticating)

						if let authErrorText {
							Text(authErrorText)
								.font(.footnote)
								.foregroundStyle(Color(uiColor: LoginInk.authError))
								.multilineTextAlignment(.center)
								.allowsHitTesting(false)
						}

						CosmicWavesView(zone: .belowActions, seed: rotation.seed, clock: $rotation.clock, visits: [])

						footer
					}
					.padding(24)
				}
				.onPreferenceChange(LoginLandmarksKey.self) { landmarks = $0 }
				.overlay(alignment: .bottomTrailing) {
					muteButton.padding(20)
				}
				.background(Color.white.ignoresSafeArea())
			}
			.preferredColorScheme(.light)
		}
		.task(id: reduceMotion) { await runSlogans(reduceMotion: reduceMotion) }
		.task { await session.makeOAuth().recordAuthEvent(.loginPromptShown, reason: .noCredentials) }
	}

	private var paused: Bool { scenePhase != .active }

	private var subtitle: some View {
		Group {
			if reduceMotion {
				subtitleLines(rotation.settledSubtitle)
			} else {
				TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: paused)) { timeline in
					subtitleLines(rotation.subtitle(at: timeline.date))
				}
			}
		}
		.loginLandmark(.subtitle)
	}

	private func subtitleLines(_ frame: SubtitleFrame) -> some View {
		ZStack {
			sloganLine(frame.outgoing)
			sloganLine(frame.incoming)
		}
		.accessibilityElement(children: .ignore)
		.accessibilityLabel(frame.incoming.text)
	}

	private func sloganLine(_ line: SloganLine) -> some View {
		Text(line.text)
			.font(.subheadline)
			.foregroundStyle(Color(uiColor: LoginInk.supportingCopy))
			.multilineTextAlignment(.center)
			/// One line, so a longer slogan swapping in cannot move the
			/// brand mark the launch intro lands on.
			.lineLimit(1)
			.minimumScaleFactor(0.85)
			.opacity(line.pose.opacity)
			.scaleEffect(line.pose.scale)
			.blur(radius: line.pose.blur)
			.allowsHitTesting(false)
	}

	func runSlogans(reduceMotion: Bool) async {
		await rotation.run(reduceMotion: reduceMotion, load: slogans.load)
	}

	private func topGap(_ geo: GeometryProxy) -> CGFloat {
		let markCenter = LaunchIntro.logoScreenFraction * UIScreen.main.bounds.height
		let markTop = markCenter - BrandMarkGeometry.side / 2
		return max(0, markTop - geo.frame(in: .global).minY - contentPadding - stackSpacing)
	}

	private let contentPadding: CGFloat = 24
	private let stackSpacing: CGFloat = 28

	private var brandMark: some View {
		Image("BrandMark")
			.resizable()
			.scaledToFit()
			.frame(width: BrandMarkGeometry.side, height: BrandMarkGeometry.side)
			.accessibilityHidden(true)
			.allowsHitTesting(false)
			.overlay(alignment: .topLeading) {
				Circle()
					.fill(Color.clear)
					.contentShape(Circle())
					.frame(width: BrandMarkGeometry.tapDiameter, height: BrandMarkGeometry.tapDiameter)
					.offset(
						x: BrandMarkGeometry.dot.x - BrandMarkGeometry.tapDiameter / 2,
						y: BrandMarkGeometry.dot.y - BrandMarkGeometry.tapDiameter / 2
					)
					.onTapGesture { replayIntro() }
					.accessibilityLabel(CatalogText.loginReplayIntro.text)
					.accessibilityAddTraits(.isButton)
			}
	}

	private var footer: some View {
		HStack(spacing: 8) {
			Link(CatalogText.loginPrivacyPolicy.text, destination: AppConfig.privacyPolicyURL)
				.foregroundStyle(Color(uiColor: LoginInk.supportingCopy))
			Text("·").allowsHitTesting(false)
			Button(CatalogText.loginReplayIntro.text) { replayIntro() }
				.buttonStyle(.plain)
		}
		.font(.footnote)
		.foregroundStyle(Color(uiColor: LoginInk.supportingCopy))
	}

	private var muteButton: some View {
		Button {
			toggleMute()
		} label: {
			Image(systemName: intro.isMuted ? "speaker.slash.fill" : "speaker.wave.2.fill")
				.font(.system(size: 18, weight: .semibold))
				.foregroundStyle(.white)
				.frame(width: 44, height: 44)
				.background(Circle().fill(Color(uiColor: LoginInk.muteDisc)))
		}
		.buttonStyle(.plain)
		.accessibilityLabel(intro.isMuted ? CatalogText.loginMusicUnmute.text : CatalogText.loginMusicMute.text)
	}

	@MainActor
	func startLogin() async {
		await authenticate(with: session.makeOAuth().makeNativeLoginAuthorizationRequest())
	}

	@MainActor
	func startSignup() async {
		await authenticate(with: session.makeOAuth().makeSignupAuthorizationRequest())
	}

	/// Clears the previous attempt's message, runs the attempt, and reports only a
	/// genuine failure — the flow answers `nil` when the user dismissed the sheet.
	@MainActor
	private func authenticate(with request: AuthorizationRequest) async {
		authErrorText = nil
		isAuthenticating = true
		await session.makeOAuth().recordAuthEvent(.loginStarted)
		let outcome = await makeFlow(session).start(request)
		isAuthenticating = false
		if outcome == nil { await session.makeOAuth().recordAuthEvent(.loginCancelled, outcome: .cancelled, reason: .userCancelled) }
		guard case .failure(let error)? = outcome else { return }
		await session.makeOAuth().recordAuthEvent(.loginFailed, outcome: .failure, reason: .unknown)
		authErrorText = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
	}

	@MainActor
	func replayIntro() {
		intro.replay()
	}

	@MainActor
	func toggleMute() {
		intro.toggleMute()
	}
}

enum BrandMarkGeometry {
	static let side: CGFloat = 72
	static let tapDiameter: CGFloat = 26

	private static let viewBox: CGFloat = 512
	private static let dotCenter = CGPoint(x: 353, y: 182)

	static let dot = CGPoint(
		x: dotCenter.x / viewBox * side,
		y: dotCenter.y / viewBox * side
	)
}

import UIKit

@MainActor
final class BackgroundSessionAppDelegate: NSObject, UIApplicationDelegate {
	private let events: BackgroundSessionEvents
	private let mediaUploads: BackgroundSessionEvents

	override convenience init() {
		self.init(events: SharedContainerUploads(), mediaUploads: ReadplaceApp.mediaUploads)
	}

	init(events: BackgroundSessionEvents, mediaUploads: BackgroundSessionEvents) {
		self.events = events
		self.mediaUploads = mediaUploads
		super.init()
	}

	func application(
		_ application: UIApplication,
		handleEventsForBackgroundURLSession identifier: String,
		completionHandler: @escaping () -> Void
	) {
		let owner = MediaUploadSessionName.isOurs(identifier) ? mediaUploads : events
		owner.resume(sessionIdentifier: identifier, whenDrained: completionHandler)
	}
}

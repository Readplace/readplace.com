import UIKit

@MainActor
protocol BackgroundTimeKeeping {
	func begin()
	func end()
}

@MainActor
final class ApplicationBackgroundTime: BackgroundTimeKeeping {
	private let application: UIApplication
	private let taskName: String
	private(set) var task = UIBackgroundTaskIdentifier.invalid

	init(application: UIApplication, taskName: String) {
		self.application = application
		self.taskName = taskName
	}

	func begin() {
		task = application.beginBackgroundTask(withName: taskName, expirationHandler: end)
	}

	func end() {
		application.endBackgroundTask(task)
		task = .invalid
	}
}

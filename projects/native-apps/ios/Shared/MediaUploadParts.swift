import Foundation

@MainActor
struct MediaUploadParts {
	static let sleep: SleepSeconds = { try await Task.sleep(nanoseconds: UInt64(max(0, $0) * 1_000_000_000)) }

	let store: MediaUploadJobStore
	let transfer: MediaUploadTransfer
	let steps: MediaUploadSteps

	init(container: AppGroupContainer, appGroupId: String, api: ReadplaceAPI, oauth: OAuthService) {
		store = MediaUploadJobStore(container: container)
		transfer = MediaUploadTransfer(
			store: store,
			appGroupId: appGroupId,
			sleep: Self.sleep,
			makeSession: { URLSession(configuration: $0, delegate: $1, delegateQueue: nil) }
		)
		steps = MediaUploadSteps(
			store: store,
			transfer: transfer,
			api: api,
			oauth: oauth,
			unseenSave: UnseenSave(containerURL: container.url),
			now: Date.init,
			sleep: Self.sleep,
			readLength: RecordingLength.read,
			writeBody: { try await $0.writeOffMainActor(to: $1) }
		)
	}

	init(store: MediaUploadJobStore, transfer: MediaUploadTransfer, steps: MediaUploadSteps) {
		self.store = store
		self.transfer = transfer
		self.steps = steps
	}
}

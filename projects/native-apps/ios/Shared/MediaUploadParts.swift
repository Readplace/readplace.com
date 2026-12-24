import Foundation

@MainActor
struct MediaUploadParts {
	static let sleep: SleepSeconds = { try await Task.sleep(nanoseconds: UInt64(max(0, $0) * 1_000_000_000)) }
	static let makeSession: MediaUploadTransfer.MakeSession = { URLSession(configuration: $0, delegate: $1, delegateQueue: nil) }
	static let now: () -> Date = { Date() }
	static let readLength: MediaUploadSteps.ReadLength = { await RecordingLength.read($0) }
	static let writeBody: MediaUploadSteps.WriteBody = { try await $0.writeOffMainActor(to: $1) }

	let store: MediaUploadJobStore
	let transfer: MediaUploadTransfer
	let steps: MediaUploadSteps

	init(container: AppGroupContainer, appGroupId: String, api: ReadplaceAPI, oauth: OAuthService) {
		store = MediaUploadJobStore(container: container)
		transfer = MediaUploadTransfer(
			store: store,
			appGroupId: appGroupId,
			sleep: Self.sleep,
			makeSession: Self.makeSession
		)
		steps = MediaUploadSteps(
			store: store,
			transfer: transfer,
			api: api,
			oauth: oauth,
			unseenSave: UnseenSave(containerURL: container.url),
			now: Self.now,
			sleep: Self.sleep,
			readLength: Self.readLength,
			writeBody: Self.writeBody
		)
	}

	init(store: MediaUploadJobStore, transfer: MediaUploadTransfer, steps: MediaUploadSteps) {
		self.store = store
		self.transfer = transfer
		self.steps = steps
	}
}

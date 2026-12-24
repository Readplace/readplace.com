import Foundation

enum SendSharedFileState: Equatable {
	case preparing(name: String?, fraction: Double?)
	case uploading(name: String, sent: Int, total: Int)
	case confirming(name: String)
	case saved(name: String)
	case uploaded(name: String)
	case waiting(name: String)
	case failed(name: String?, reason: MediaUploadFailureReason, detail: String?)
	case notSignedIn
	case storageUnavailable(OSStatus)
	case cancelled
}

@MainActor
final class SendSharedFile {
	typealias CopyFile = (_ source: URL, _ destination: URL) throws -> Void
	typealias OnState = (SendSharedFileState) -> Void

	private enum Arrival {
		case copied(MediaUploadClaim, name: String)
		case failed(name: String?, MediaUploadFailureReason)
	}

	private let tokens: TokenStore
	private let oauth: OAuthService
	private let store: MediaUploadJobStore
	private let steps: MediaUploadSteps
	private let now: () -> Date
	private let copyFile: CopyFile
	private let onState: OnState
	private var fetching: Progress?
	private var running: (id: MediaUploadId, task: Task<MediaUploadEnding, Never>)?
	private var isCancelled = false
	private var isClosed = false

	init(
		tokens: TokenStore,
		oauth: OAuthService,
		store: MediaUploadJobStore,
		steps: MediaUploadSteps,
		now: @escaping () -> Date,
		copyFile: @escaping CopyFile,
		onState: @escaping OnState
	) {
		self.tokens = tokens
		self.oauth = oauth
		self.store = store
		self.steps = steps
		self.now = now
		self.copyFile = copyFile
		self.onState = onState
	}

	func run(_ file: SharedFile) async {
		let last = await send(file)
		if !isClosed { onState(last) }
	}

	func cancel() {
		isCancelled = true
		fetching?.cancel()
		guard let running, steps.discard(running.id) else { return }
		running.task.cancel()
	}

	func close() async {
		isClosed = true
		running?.task.cancel()
		_ = await running?.task.value
	}

	private func send(_ file: SharedFile) async -> SendSharedFileState {
		switch tokens.loadTokens() {
		case .failure(let error): return .storageUnavailable(error.status)
		case .success(nil): return .notSignedIn
		case .success: break
		}
		guard let accountEpoch = try? await oauth.snapshot().accountEpoch else { return .notSignedIn }
		onState(.preparing(name: nil, fraction: nil))
		switch await fetch(file, accountEpoch: accountEpoch) {
		case .copied(let claim, _) where isCancelled:
			_ = steps.discard(claim.id)
			return .cancelled
		case .copied(let claim, let name) where isClosed:
			try? store.release(claim)
			return .waiting(name: name)
		case .failed where isCancelled:
			return .cancelled
		case .failed(let name, let reason):
			return .failed(name: name, reason: reason, detail: nil)
		case .copied(let claim, let name):
			let task = Task { await steps.run(claim, maySend: true) { [self] in show($0, sent: $1) } }
			running = (claim.id, task)
			return state(after: await task.value, of: claim.id, name: name)
		}
	}

	private func fetch(_ file: SharedFile, accountEpoch: String) async -> Arrival {
		let (store, steps, now, copyFile) = (store, steps, now, copyFile)
		var observation: NSKeyValueObservation?
		let arrival = await withCheckedContinuation { continuation in
			let progress = file.provider.loadFileRepresentation(forTypeIdentifier: file.typeIdentifier) { url, _ in
				continuation.resume(returning: Self.copyIn(url, accountEpoch: accountEpoch, to: store, steps: steps, now: now, copyFile: copyFile))
			}
			fetching = progress
			observation = progress.observe(\.fractionCompleted) { progress, _ in
				let fraction = progress.fractionCompleted
				DispatchQueue.main.async { MainActor.assumeIsolated { self.showFetching(fraction) } }
			}
		}
		observation?.invalidate()
		fetching = nil
		return arrival
	}

	private func showFetching(_ fraction: Double) {
		if fetching != nil { onState(.preparing(name: nil, fraction: fraction)) }
	}

	private nonisolated static func copyIn(
		_ url: URL?, accountEpoch: String, to store: MediaUploadJobStore, steps: MediaUploadSteps, now: () -> Date,
		copyFile: CopyFile
	) -> Arrival {
		guard let url else { return .failed(name: nil, .fileUnreadable) }
		let name = url.lastPathComponent
		var created: MediaUploadClaim?
		do {
			let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize
			guard let size else { throw CocoaError(.fileReadUnknown) }
			let claim = try store.create(accountEpoch: accountEpoch, fileName: name, byteLength: size, now: now())
			created = claim
			let renewing = Task { await steps.keepClaim(claim) }
			defer { renewing.cancel() }
			try copyFile(url, store.sourceURL(of: claim.id, fileName: name))
			try store.update(claim, now: now()) { $0.move(to: .copied) }
			return .copied(claim, name: name)
		} catch {
			if let created { try? store.remove(created) }
			return .failed(name: name, (error as? CocoaError)?.code == .fileWriteOutOfSpace ? .noSpace : .fileUnreadable)
		}
	}

	private func show(_ job: MediaUploadJob, sent fraction: Double?) {
		guard !isClosed else { return }
		switch job.state {
		case .copied:
			onState(.preparing(name: job.fileName, fraction: nil))
		case .sending where job.confirmSentAt == nil:
			onState(.uploading(name: job.fileName, sent: job.bytesSent(fraction ?? 0), total: job.byteLength))
		case .sending, .received:
			onState(.confirming(name: job.fileName))
		case .copying, .needsAttention:
			break
		}
	}

	private func state(after ending: MediaUploadEnding, of id: MediaUploadId, name: String) -> SendSharedFileState {
		switch ending {
		case .saved: return .saved(name: name)
		case .needsAttention(let job): return state(of: job, name: name)
		case .waiting(let uploaded): return uploaded ? .uploaded(name: name) : .waiting(name: name)
		case .busyElsewhere, .stopped: return found(id, name: name)
		}
	}

	private func found(_ id: MediaUploadId, name: String) -> SendSharedFileState {
		guard let job = store.load(id) else { return .cancelled }
		return state(of: job, name: name)
	}

	private func state(of job: MediaUploadJob, name: String) -> SendSharedFileState {
		if let failure = job.failure { return failed(job, failure, name: name) }
		return job.state == .received ? .uploaded(name: name) : .waiting(name: name)
	}

	private func failed(_ job: MediaUploadJob, _ failure: MediaUploadFailure, name: String) -> SendSharedFileState {
		if !failure.canRetry, !isClosed { _ = steps.discard(job.id) }
		return .failed(name: name, reason: failure.reason, detail: failure.detail)
	}
}

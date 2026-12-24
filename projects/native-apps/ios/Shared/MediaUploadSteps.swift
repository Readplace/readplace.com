import Foundation

enum MediaUploadEnding: Equatable {
	case saved
	case needsAttention(MediaUploadJob)
	case waiting(uploaded: Bool)
	case busyElsewhere
	case stopped
}

@MainActor
final class MediaUploadSteps {
	typealias OnChange = (MediaUploadJob, Double?) -> Void
	typealias ReadLength = (URL) async -> TimeInterval?
	typealias WriteBody = (MultipartFileForm, URL) async throws -> Void

	private static let secondsBetweenRenewals: TimeInterval = 10
	private static let storageFormSeconds: TimeInterval = 3600
	private static let mostAttempts = 3
	private static let mostStorageRefusals = 2
	private static let mostTries = 8
	private static let firstRetrySeconds: TimeInterval = 30
	private static let longestRetrySeconds: TimeInterval = 300

	private final class Run {
		let claim: MediaUploadClaim
		let maySend: Bool
		let onChange: OnChange
		var job: MediaUploadJob

		init(claim: MediaUploadClaim, maySend: Bool, onChange: @escaping OnChange, job: MediaUploadJob) {
			self.claim = claim
			self.maySend = maySend
			self.onChange = onChange
			self.job = job
		}
	}

	private let store: MediaUploadJobStore
	private let transfer: MediaUploadTransfer
	private let api: ReadplaceAPI
	private let oauth: OAuthService
	private let unseenSave: UnseenSave
	private let now: () -> Date
	private let sleep: SleepSeconds
	private let readLength: ReadLength
	private let writeBody: WriteBody

	init(
		store: MediaUploadJobStore,
		transfer: MediaUploadTransfer,
		api: ReadplaceAPI,
		oauth: OAuthService,
		unseenSave: UnseenSave,
		now: @escaping () -> Date,
		sleep: @escaping SleepSeconds,
		readLength: @escaping ReadLength,
		writeBody: @escaping WriteBody
	) {
		self.store = store
		self.transfer = transfer
		self.api = api
		self.oauth = oauth
		self.unseenSave = unseenSave
		self.now = now
		self.sleep = sleep
		self.readLength = readLength
		self.writeBody = writeBody
	}

	func run(_ claim: MediaUploadClaim, maySend: Bool, onChange: @escaping OnChange) async -> MediaUploadEnding {
		guard let job = store.load(claim.id) else { return .stopped }
		let run = Run(claim: claim, maySend: maySend, onChange: onChange, job: job)
		onChange(job, nil)
		let ending = await withTaskGroup(of: MediaUploadEnding.self) { group in
			group.addTask { @MainActor in await self.carry(run) }
			group.addTask { @MainActor in await self.keepClaim(claim) }
			var first = MediaUploadEnding.stopped
			for await ending in group {
				first = ending
				break
			}
			group.cancelAll()
			return first
		}
		letGo(run, after: ending)
		return ending
	}

	func discard(_ id: MediaUploadId) -> Bool {
		let job = store.load(id)
		guard store.discard(id) else { return false }
		if let job, job.state == .sending { transfer.cancel(id, attempt: job.attempt) }
		return true
	}

	func tryAgain(_ claim: MediaUploadClaim) throws {
		guard store.load(claim.id)?.failure?.canRetry == true else { return }
		try store.update(claim, now: now()) { job in
			job.move(to: .received)
			job.confirmOnly = true
		}
	}

	private func letGo(_ run: Run, after ending: MediaUploadEnding) {
		do {
			try store.release(run.claim)
		} catch {
			let isGone = error as? MediaUploadClaimLost == .removed && ending != .saved
			if isGone, run.job.state == .sending { transfer.cancel(run.claim.id, attempt: run.job.attempt) }
		}
	}

	@discardableResult
	func keepClaim(_ claim: MediaUploadClaim) async -> MediaUploadEnding {
		repeat {
			try? await sleep(Self.secondsBetweenRenewals)
		} while !Task.isCancelled && !hasLost(claim)
		return .stopped
	}

	private func hasLost(_ claim: MediaUploadClaim) -> Bool {
		do {
			try store.renew(claim, now: now())
			return false
		} catch {
			return error is MediaUploadClaimLost
		}
	}

	private func carry(_ run: Run) async -> MediaUploadEnding {
		do {
			return try await stepUntilEnding(run)
		} catch {
			let hasStopped = error is CancellationError || error is MediaUploadClaimLost
			return hasStopped ? .stopped : .waiting(uploaded: run.job.state == .received)
		}
	}

	private func stepUntilEnding(_ run: Run) async throws -> MediaUploadEnding {
		if let ending = try await step(run) { return ending }
		return try await stepUntilEnding(run)
	}

	private func step(_ run: Run) async throws -> MediaUploadEnding? {
		if run.job.confirmSentAt != nil, run.job.failure == nil { return try await askAboutLostConfirm(run) }
		switch run.job.state {
		case .copying: return try fail(run, .shareAgain)
		case .copied: return try await stageAndSend(run)
		case .sending: return try await followTransfer(run)
		case .received: return try await confirm(run)
		case .needsAttention: return .needsAttention(run.job)
		}
	}

	private func update(_ run: Run, _ change: (inout MediaUploadJob) -> Void) throws {
		run.job = try store.update(run.claim, now: now(), change)
		run.onChange(run.job, nil)
	}

	private func fail(
		_ run: Run, _ reason: MediaUploadFailureReason, detail: String? = nil, canRetry: Bool = false
	) throws -> MediaUploadEnding {
		try update(run) { $0.move(to: .needsAttention(MediaUploadFailure(reason: reason, detail: detail, canRetry: canRetry))) }
		return .needsAttention(run.job)
	}

	private func save(_ run: Run) throws -> MediaUploadEnding {
		try store.remove(run.claim)
		unseenSave.record()
		return .saved
	}

	private func tryLater(_ run: Run, after error: Error? = nil) throws -> MediaUploadEnding {
		let isOffline = (error as? URLError)?.code == .notConnectedToInternet
		let tries = run.job.tries + (isOffline ? 0 : 1)
		if tries >= Self.mostTries, run.job.confirmSentAt == nil { return try fail(run, .shareAgain) }
		let doubled = Self.firstRetrySeconds * pow(2, Double(min(tries, Self.mostTries) - 1))
		let wait = isOffline ? Self.firstRetrySeconds : min(Self.longestRetrySeconds, doubled)
		let nextTryAt = now().addingTimeInterval(wait)
		try update(run) { job in
			job.tries = tries
			job.nextTryAt = nextTryAt
		}
		return .waiting(uploaded: run.job.state == .received)
	}

	private func signInProblem(_ run: Run) async throws -> MediaUploadEnding? {
		do {
			guard try await oauth.snapshot().accountEpoch != run.job.accountEpoch else { return nil }
		} catch OAuthError.noRefreshToken {
			return try fail(run, .signInAgain)
		} catch {
			return try tryLater(run)
		}
		try store.remove(run.claim)
		return .stopped
	}

	private func endAfter(_ error: Error, _ run: Run) throws -> MediaUploadEnding {
		try Task.checkCancellation()
		switch error {
		case let refusal as UploadRefusal:
			return try endAfter(status: refusal.status, text: refusal.readerText, run)
		case APIError.refused(let messages):
			let text = messages.map(\.plainText).joined(separator: "\n")
			return try fail(run, .refused, detail: text.isEmpty ? nil : text)
		case APIError.server(let status, _, let message):
			return try endAfter(status: status, text: message, run)
		case APIError.decoding:
			return try fail(run, run.job.confirmSentAt == nil ? .refused : .mayAlreadyBeSaved)
		case APIError.unauthorized, APIError.noToken:
			return try fail(run, .signInAgain)
		default:
			return try tryLater(run, after: error)
		}
	}

	private func endAfter(status: Int, text: String?, _ run: Run) throws -> MediaUploadEnding {
		guard (400...499).contains(status), status != 429 else { return try tryLater(run) }
		return try fail(run, .refused, detail: text)
	}

	private func askAboutLostConfirm(_ run: Run) async throws -> MediaUploadEnding? {
		guard let selfHref = run.job.selfHref else { return try fail(run, .mayAlreadyBeSaved) }
		if let ending = try await signInProblem(run) { return ending }
		let settlement: UploadSettlement
		do {
			settlement = try await api.askAboutUpload(selfHref: selfHref)
		} catch let refusal as UploadRefusal where refusal.status == 404 {
			return try fail(run, .mayAlreadyBeSaved)
		} catch let refusal as UploadRefusal where refusal.isSavedButUnprocessed {
			return try save(run)
		} catch {
			return try endAfter(error, run)
		}
		return settlement == .saved ? try save(run) : try await confirm(run)
	}

	private func confirm(_ run: Run) async throws -> MediaUploadEnding? {
		guard let confirm = run.job.confirm else { return try fail(run, .shareAgain) }
		if let ending = try await signInProblem(run) { return ending }
		let sentAt = now()
		try update(run) { $0.confirmSentAt = sentAt }
		do {
			let settlement = try await api.confirmUpload(confirm)
			if settlement == .saved { return try save(run) }
		} catch {
			return try await goOn(run, afterConfirmFailed: error)
		}
		try update(run) { $0.confirmSentAt = nil }
		return try tryLater(run)
	}

	private func goOn(_ run: Run, afterConfirmFailed error: Error) async throws -> MediaUploadEnding? {
		try Task.checkCancellation()
		if case APIError.decoding = error { return try fail(run, .mayAlreadyBeSaved) }
		guard Self.saysNothingWasSaved(error) else { return .waiting(uploaded: run.job.state == .received) }
		try update(run) { $0.confirmSentAt = nil }
		guard let refusal = error as? UploadRefusal else { return try endAfter(error, run) }
		if refusal.isSavedButUnprocessed { return try save(run) }
		if refusal.canBeRetriedLater { return try fail(run, .refused, detail: refusal.readerText, canRetry: true) }
		guard [404, 409].contains(refusal.status) else { return try endAfter(refusal, run) }
		if run.job.confirmOnly { return try fail(run, .shareAgain) }
		return refusal.status == 409 ? try await sendAgain(run) : try startAgain(run)
	}

	private static func saysNothingWasSaved(_ error: Error) -> Bool {
		if let refusal = error as? UploadRefusal { return refusal.status < 500 }
		if let network = error as? URLError {
			return [.notConnectedToInternet, .cannotFindHost, .cannotConnectToHost].contains(network.code)
		}
		return true
	}

	private func startAgain(_ run: Run) throws -> MediaUploadEnding? {
		try update(run) { $0.move(to: .copied) }
		return nil
	}

	private func problemWithSending(_ run: Run) throws -> MediaUploadEnding? {
		if run.job.attempt >= Self.mostAttempts { return try fail(run, .shareAgain) }
		if run.maySend { return nil }
		try update(run) { $0.move(to: .copied) }
		return .waiting(uploaded: false)
	}

	private func sendAgain(_ run: Run) async throws -> MediaUploadEnding? {
		guard let stagedAt = run.job.stagedAt, now().timeIntervalSince(stagedAt) < Self.storageFormSeconds,
			let body = store.bodyURL(of: run.job)
		else { return try startAgain(run) }
		if let ending = try problemWithSending(run) { return ending }
		return try await send(run, body: body)
	}

	private func stageAndSend(_ run: Run) async throws -> MediaUploadEnding? {
		if let ending = try problemWithSending(run) { return ending }
		if let ending = try await signInProblem(run) { return ending }
		let staged: StagedUpload
		do {
			guard let uploadHref = try await api.rediscoverReadlist().uploadHref else { return try fail(run, .noUploadLink) }
			if let ending = try await signInProblem(run) { return ending }
			let entry = try await api.loadUploadEntry(href: uploadHref)
			if let failure = await reasonToRefuse(run.job, by: entry) { return try fail(run, failure.reason, detail: failure.detail) }
			if let ending = try await signInProblem(run) { return ending }
			staged = try await api.stageUpload(entry: entry, fileName: run.job.fileName, byteLength: run.job.byteLength)
		} catch let lost as MediaUploadClaimLost {
			throw lost
		} catch {
			return try endAfter(error, run)
		}
		guard let storage = staged.storage else { return try fail(run, .refused) }
		return try await writeAndSend(run, staged: staged, storage: storage)
	}

	private func reasonToRefuse(_ job: MediaUploadJob, by entry: UploadEntry) async -> MediaUploadFailure? {
		if job.byteLength == 0 { return MediaUploadFailure(reason: .empty) }
		let fileExtension = ".\((job.fileName as NSString).pathExtension.lowercased())"
		let kind = entry.kinds.first { $0.mediaType(for: fileExtension) != nil }
		guard let kind, let mediaType = kind.mediaType(for: fileExtension) else {
			return MediaUploadFailure(reason: .unsupportedType, detail: entry.kinds.map(\.description).joined(separator: "\n"))
		}
		if job.byteLength > kind.uploadCeilingBytes { return MediaUploadFailure(reason: .tooLarge, detail: kind.ceilingLabel) }
		guard mediaType.hasPrefix("audio/") || mediaType.hasPrefix("video/"),
			let allowance = entry.transcriptAllowanceSeconds,
			let length = await readLength(store.sourceURL(of: job.id, fileName: job.fileName)), Int(length.rounded()) > allowance
		else { return nil }
		return MediaUploadFailure(reason: .tooLong, detail: entry.transcriptAllowance)
	}

	private func writeAndSend(_ run: Run, staged: StagedUpload, storage: StorageForm) async throws -> MediaUploadEnding? {
		let form = MultipartFileForm(
			boundary: UUID().uuidString,
			textParts: storage.hiddenFields,
			fileFieldName: storage.fileFieldName,
			file: store.sourceURL(of: run.job.id, fileName: run.job.fileName)
		)
		let body = store.newBodyURL(for: run.claim)
		if let earlier = store.bodyURL(of: run.job) { try? FileManager.default.removeItem(at: earlier) }
		let stagedAt = now()
		try update(run) { job in
			job.selfHref = staged.selfHref
			job.confirm = staged.confirm
			job.storageHref = storage.address
			job.stagedAt = stagedAt
			job.bodyName = body.lastPathComponent
			job.contentType = form.contentType
			job.confirmSentAt = nil
		}
		do {
			try await writeBody(form, body)
		} catch {
			try Task.checkCancellation()
			return try fail(run, (error as? CocoaError)?.code == .fileWriteOutOfSpace ? .noSpace : .fileUnreadable)
		}
		return try await send(run, body: body)
	}

	private func send(_ run: Run, body: URL) async throws -> MediaUploadEnding? {
		if let ending = try await signInProblem(run) { return ending }
		try update(run) { job in
			job.move(to: .sending)
			job.attempt += 1
			job.tries = 0
			job.nextTryAt = nil
		}
		let answer = try await transfer.send(run.job, body: body) { run.onChange(run.job, $0) }
		return try await goOn(run, after: answer)
	}

	private func followTransfer(_ run: Run) async throws -> MediaUploadEnding? {
		let answer = try await transfer.attach(run.claim.id, attempt: run.job.attempt) { run.onChange(run.job, $0) }
		return try await goOn(run, after: answer ?? .broken)
	}

	private func goOn(_ run: Run, after answer: StorageAnswer) async throws -> MediaUploadEnding? {
		switch answer {
		case .busyElsewhere:
			return .busyElsewhere
		case .answered(201):
			try update(run) { $0.move(to: .received) }
			return nil
		case .answered(let status) where status < 500:
			if run.job.storageRefusals + 1 >= Self.mostStorageRefusals { return try fail(run, .shareAgain) }
			try update(run) { job in
				job.storageRefusals += 1
				job.move(to: .copied)
			}
			return nil
		case .answered, .broken:
			return try await confirm(run)
		}
	}
}

private extension UploadKind {
	func mediaType(for fileExtension: String) -> String? {
		accepts.first { $0.value.contains { $0.lowercased() == fileExtension } }?.key
	}
}

private extension UploadRefusal {
	var isSavedButUnprocessed: Bool { status == 422 && code == "upload_failed" }

	var canBeRetriedLater: Bool {
		status == 403 || (status == 422 && ["book-quota", "transcript-quota"].contains(code))
	}
}

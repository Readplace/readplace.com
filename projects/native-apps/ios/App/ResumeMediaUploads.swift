import Combine
import Foundation

struct MediaUpload: Identifiable, Equatable {
	let job: MediaUploadJob
	let fraction: Double?

	var id: MediaUploadId { job.id }
}

@MainActor
final class ResumeMediaUploads: ObservableObject, BackgroundSessionEvents {
	private static let secondsUntilAnotherTry: TimeInterval = 30

	@Published private(set) var uploads: [MediaUpload] = []
	@Published private(set) var savedCount = 0

	private let parts: MediaUploadParts
	private let oauth: OAuthService
	private let now: () -> Date
	private let sleep: SleepSeconds
	private let makeBackgroundTime: () -> BackgroundTimeKeeping
	private var accountEpoch: String?
	private var runs: [MediaUploadId: Task<Void, Never>] = [:]
	private var busyUntil: [MediaUploadId: Date] = [:]
	private var nextLook: Task<Void, Never>?
	private var skipped: Set<MediaUploadId> = []
	private var signOuts = 0

	init(
		parts: MediaUploadParts,
		oauth: OAuthService,
		now: @escaping () -> Date,
		sleep: @escaping SleepSeconds,
		makeBackgroundTime: @escaping () -> BackgroundTimeKeeping
	) {
		self.parts = parts
		self.oauth = oauth
		self.now = now
		self.sleep = sleep
		self.makeBackgroundTime = makeBackgroundTime
	}

	func look() {
		let signOutsSeen = signOuts
		Task { await lookAtEveryJob(signOutsSeen: signOutsSeen) }
	}

	func discard(_ id: MediaUploadId) {
		guard parts.steps.discard(id) else { return }
		runs[id]?.cancel()
		publish()
		setNextLook()
	}

	func tryAgain(_ id: MediaUploadId) {
		guard let claim = parts.store.claim(id, now: now()) else { return }
		try? parts.steps.tryAgain(claim)
		run(claim, maySend: true)
	}

	func stop(_ sending: [MediaUploadJob]) {
		for job in sending { parts.transfer.cancel(job.id, attempt: job.attempt) }
		signOuts += 1
		nextLook?.cancel()
		accountEpoch = nil
		uploads = []
	}

	nonisolated func resume(sessionIdentifier: String, whenDrained: @escaping () -> Void) {
		Task { await wake(sessionIdentifier: sessionIdentifier, whenDrained: whenDrained) }
	}

	private func wake(sessionIdentifier: String, whenDrained: () -> Void) async {
		await parts.transfer.eventsDelivered(sessionIdentifier: sessionIdentifier)
		let time = makeBackgroundTime()
		time.begin()
		whenDrained()
		if let id = MediaUploadSessionName(identifier: sessionIdentifier)?.id { await finish(id) }
		time.end()
	}

	private func finish(_ id: MediaUploadId) async {
		if let run = runs[id] { return await run.value }
		await start(id, maySend: false)?.value
	}

	private func lookAtEveryJob(signOutsSeen: Int) async {
		guard let epoch = try? await oauth.snapshot().accountEpoch, signOutsSeen == signOuts else { return }
		skipped = Set(runs.keys)
		accountEpoch = epoch
		for job in parts.store.loadAll() where runs[job.id] == nil {
			if job.accountEpoch != epoch { remove(job) }
			else if job.failure == nil, job.nextTryAt.map({ $0 <= now() }) ?? true { start(job.id, maySend: true) }
		}
		publish()
		setNextLook()
	}

	private func remove(_ job: MediaUploadJob) {
		guard let claim = parts.store.claim(job.id, now: now()) else { return }
		try? parts.store.remove(claim)
		if job.state == .sending { parts.transfer.cancel(job.id, attempt: job.attempt) }
	}

	@discardableResult
	private func start(_ id: MediaUploadId, maySend: Bool) -> Task<Void, Never>? {
		guard let claim = parts.store.claim(id, now: now()) else { return nil }
		return run(claim, maySend: maySend)
	}

	@discardableResult
	private func run(_ claim: MediaUploadClaim, maySend: Bool) -> Task<Void, Never> {
		let run = Task {
			let ending = await parts.steps.run(claim, maySend: maySend) { [self] in show($0, fraction: $1) }
			ended(claim.id, ending)
		}
		runs[claim.id] = run
		return run
	}

	private func ended(_ id: MediaUploadId, _ ending: MediaUploadEnding) {
		runs[id] = nil
		busyUntil[id] = ending == .busyElsewhere ? now().addingTimeInterval(Self.secondsUntilAnotherTry) : nil
		if ending == .saved { savedCount += 1 }
		if skipped.remove(id) != nil, ending == .waiting(uploaded: false) { look() }
		publish()
		setNextLook()
	}

	private func show(_ job: MediaUploadJob, fraction: Double?) {
		guard let index = uploads.firstIndex(where: { $0.id == job.id }) else { return }
		uploads[index] = MediaUpload(job: job, fraction: fraction)
	}

	private func publish() {
		let fractions = Dictionary(uniqueKeysWithValues: uploads.map { ($0.id, $0.fraction) })
		uploads = parts.store.loadAll().filter { $0.accountEpoch == accountEpoch }.map { job in
			MediaUpload(job: job, fraction: runs[job.id] == nil ? nil : fractions[job.id] ?? nil)
		}
	}

	private func setNextLook() {
		nextLook?.cancel()
		let current = now()
		let resting = parts.store.loadAll().filter { $0.failure == nil && runs[$0.id] == nil }
		let times = resting.flatMap { [$0.nextTryAt, $0.heldUntil] }.compactMap { $0 } + Array(busyUntil.values)
		guard let next = times.filter({ $0 > current }).min() else { return }
		nextLook = Task {
			try? await sleep(next.timeIntervalSince(current))
			if !Task.isCancelled { look() }
		}
	}
}

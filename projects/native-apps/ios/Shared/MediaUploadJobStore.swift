import Foundation

enum MediaUploadClaimLost: Error, Equatable {
	case removed
	case taken
}

struct MediaUploadStoreUnavailable: Error {}

struct MediaUploadJobStore {
	private let directory: URL
	private let lock: SharedFileLock
	private let files: FileManager

	init(container: AppGroupContainer, files: FileManager = .default) {
		directory = container.url.appendingPathComponent("Library/Application Support/media-uploads", isDirectory: true)
		lock = SharedFileLock(
			url: { container.url.appendingPathComponent("media-uploads.lock", isDirectory: false) },
			unavailable: MediaUploadStoreUnavailable()
		)
		self.files = files
	}

	func create(accountEpoch: String, fileName: String, byteLength: Int, now: Date) throws -> MediaUploadClaim {
		try lock.withLock {
			try makeDirectory()
			let claim = MediaUploadClaim(id: MediaUploadId(), heldBy: UUID().uuidString.lowercased())
			var job = MediaUploadJob(
				id: claim.id, accountEpoch: accountEpoch, fileName: fileName, byteLength: byteLength, createdAt: now
			)
			job.hold(by: claim.heldBy, at: now)
			try write(job)
			return claim
		}
	}

	func claim(_ id: MediaUploadId, now: Date) -> MediaUploadClaim? {
		try? lock.withLock {
			guard var job = try record(of: id), !job.isHeld(at: now) else { return nil }
			let claim = MediaUploadClaim(id: id, heldBy: UUID().uuidString.lowercased())
			job.hold(by: claim.heldBy, at: now)
			try write(job)
			return claim
		}
	}

	func renew(_ claim: MediaUploadClaim, now: Date) throws {
		try update(claim, now: now) { _ in }
	}

	@discardableResult
	func update(_ claim: MediaUploadClaim, now: Date, _ change: (inout MediaUploadJob) -> Void) throws -> MediaUploadJob {
		try lock.withLock {
			var job = try heldRecord(of: claim)
			change(&job)
			job.hold(by: claim.heldBy, at: now)
			try write(job)
			if job.failure != nil { removeFiles(of: claim.id, keepingRecord: true) }
			return job
		}
	}

	func release(_ claim: MediaUploadClaim) throws {
		try lock.withLock {
			var job = try heldRecord(of: claim)
			job.letGo()
			try write(job)
		}
	}

	func remove(_ claim: MediaUploadClaim) throws {
		try lock.withLock {
			_ = try heldRecord(of: claim)
			delete(claim.id)
		}
	}

	func markReceived(_ id: MediaUploadId, attempt: Int) {
		try? lock.withLock {
			guard var job = try record(of: id), job.state == .sending, job.attempt == attempt else { return }
			job.move(to: .received)
			try write(job)
		}
	}

	func discard(_ id: MediaUploadId) -> Bool {
		let discarded = try? lock.withLock {
			if let job = try record(of: id), !job.canBeDiscarded { return false }
			delete(id)
			return true
		}
		return discarded ?? false
	}

	func load(_ id: MediaUploadId) -> MediaUploadJob? {
		try? record(of: id)
	}

	func loadAll() -> [MediaUploadJob] {
		names()
			.filter { $0.hasSuffix(".json") }
			.compactMap { load(MediaUploadId(raw: String($0.dropLast(".json".count)))) }
			.sorted { $0.createdAt < $1.createdAt }
	}

	func purgeAll() {
		try? lock.withLock {
			for name in names() { removeFile(named: name) }
		}
	}

	func sourceURL(of id: MediaUploadId, fileName: String) -> URL {
		let source = directory.appendingPathComponent("\(id.raw).source", isDirectory: false)
		return source.appendingPathExtension((fileName as NSString).pathExtension)
	}

	func newBodyURL(for claim: MediaUploadClaim) -> URL {
		directory.appendingPathComponent("\(claim.id.raw).\(claim.heldBy).multipart", isDirectory: false)
	}

	func bodyURL(of job: MediaUploadJob) -> URL? {
		job.bodyName.map { directory.appendingPathComponent($0, isDirectory: false) }
	}

	private func makeDirectory() throws {
		try files.createDirectory(
			at: directory,
			withIntermediateDirectories: true,
			attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
		)
		var folder = directory
		var values = URLResourceValues()
		values.isExcludedFromBackup = true
		try folder.setResourceValues(values)
	}

	private func recordURL(of id: MediaUploadId) -> URL {
		directory.appendingPathComponent("\(id.raw).json", isDirectory: false)
	}

	private func record(of id: MediaUploadId) throws -> MediaUploadJob? {
		let data: Data
		do { data = try Data(contentsOf: recordURL(of: id)) }
		catch CocoaError.fileReadNoSuchFile { return nil }
		return try JSONDecoder().decode(MediaUploadJob.self, from: data)
	}

	private func heldRecord(of claim: MediaUploadClaim) throws -> MediaUploadJob {
		guard let job = try record(of: claim.id) else {
			delete(claim.id)
			throw MediaUploadClaimLost.removed
		}
		guard job.heldBy == claim.heldBy else { throw MediaUploadClaimLost.taken }
		return job
	}

	private func write(_ job: MediaUploadJob) throws {
		try JSONEncoder().encode(job).write(to: recordURL(of: job.id), options: .atomic)
	}

	private func delete(_ id: MediaUploadId) {
		try? files.removeItem(at: recordURL(of: id))
		removeFiles(of: id, keepingRecord: false)
	}

	private func removeFiles(of id: MediaUploadId, keepingRecord: Bool) {
		let recordName = recordURL(of: id).lastPathComponent
		for name in names() where name.hasPrefix("\(id.raw).") && !(keepingRecord && name == recordName) {
			removeFile(named: name)
		}
	}

	private func removeFile(named name: String) {
		try? files.removeItem(at: directory.appendingPathComponent(name, isDirectory: false))
	}

	private func names() -> [String] {
		(try? files.contentsOfDirectory(atPath: directory.path)) ?? []
	}
}

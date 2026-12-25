import Foundation

struct MediaUploadId: Codable, Hashable {
	let raw: String

	init() { raw = UUID().uuidString.lowercased() }
	init(raw: String) { self.raw = raw }
}

struct MediaUploadClaim: Equatable {
	let id: MediaUploadId
	let heldBy: String
}

enum MediaUploadFailureReason: String, Codable, CaseIterable {
	case refused
	case unsupportedType
	case tooLarge
	case tooLong
	case empty
	case noSpace
	case fileUnreadable
	case noUploadLink
	case shareAgain
	case signInAgain
	case mayAlreadyBeSaved
}

struct MediaUploadFailure: Codable, Equatable {
	let reason: MediaUploadFailureReason
	var detail: String?
	var canRetry = false
}

enum MediaUploadState: Codable, Equatable {
	case copying
	case copied
	case sending
	case received
	case needsAttention(MediaUploadFailure)
}

struct MediaUploadJob: Codable, Equatable {
	static let claimSeconds: TimeInterval = 60

	let id: MediaUploadId
	let accountEpoch: String
	let fileName: String
	let byteLength: Int
	let createdAt: Date
	private(set) var state: MediaUploadState = .copying
	var selfHref: String?
	var confirm: UploadConfirm?
	var storageHref: URL?
	var stagedAt: Date?
	var bodyName: String?
	var contentType: String?
	var attempt = 0
	var storageRefusals = 0
	var confirmSentAt: Date?
	var confirmOnly = false
	var tries = 0
	var nextTryAt: Date?
	private(set) var heldBy: String?
	private(set) var heldUntil: Date?

	init(id: MediaUploadId, accountEpoch: String, fileName: String, byteLength: Int, createdAt: Date) {
		self.id = id
		self.accountEpoch = accountEpoch
		self.fileName = fileName
		self.byteLength = byteLength
		self.createdAt = createdAt
	}

	var failure: MediaUploadFailure? {
		guard case .needsAttention(let failure) = state else { return nil }
		return failure
	}

	var canBeDiscarded: Bool {
		failure != nil || (state != .received && confirmSentAt == nil)
	}

	func bytesSent(_ fraction: Double) -> Int {
		Int((Double(byteLength) * fraction).rounded())
	}

	func isHeld(at now: Date) -> Bool {
		heldUntil.map { $0 > now } ?? false
	}

	mutating func move(to next: MediaUploadState) {
		guard next != state else { return }
		state = next
		tries = 0
		nextTryAt = nil
	}

	mutating func hold(by holder: String, at now: Date) {
		heldBy = holder
		heldUntil = now.addingTimeInterval(Self.claimSeconds)
	}

	mutating func letGo() {
		heldBy = nil
		heldUntil = confirmSentAt?.addingTimeInterval(Self.claimSeconds)
	}
}

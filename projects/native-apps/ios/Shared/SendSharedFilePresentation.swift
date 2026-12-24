import Foundation

struct SendSharedFilePresentation: Equatable {
	enum Activity: Equatable {
		case spinner
		case bar(Double, spoken: String)
		case symbol(String, ShareStatusTone)
	}

	let title: String
	let captions: [String]
	let activity: Activity
	let canCancel: Bool
	let canClose: Bool
	private(set) var staysUntilClosed = true
	private(set) var announcement: String?

	init?(_ state: SendSharedFileState) {
		switch state {
		case .preparing(let name, let fraction):
			self.init(
				title: CatalogText.shareSheetPreparing.text,
				captions: [name].compactMap { $0 },
				activity: Self.fetching(fraction),
				canCancel: true,
				canClose: false
			)
		case .uploading(let name, let sent, let total):
			let progress = progressLines(sent: sent, total: total)
			self.init(
				title: CatalogFormat.mediaUploadUploadingTitle(fileName: name),
				captions: progress + [CatalogText.mediaUploadCardCanClose.text],
				activity: .bar(Double(sent) / Double(max(1, total)), spoken: progress[0]),
				canCancel: true
			)
		case .confirming(let name):
			self.init(title: CatalogText.shareSheetSaving.text, captions: [name], activity: .spinner)
		case .saved(let name):
			self.init(
				ending: CatalogText.mediaUploadSaved.text, [name], "checkmark.circle.fill", .success, staysUntilClosed: false
			)
		case .uploaded:
			self.init(
				ending: CatalogText.mediaUploadCardUploaded.text, [CatalogText.mediaUploadCardOpenToFinish.text],
				"checkmark.circle.fill", .success
			)
		case .waiting:
			self.init(
				ending: CatalogText.mediaUploadWaiting.text, [CatalogText.mediaUploadCardOpenToFinish.text],
				"exclamationmark.triangle.fill", .warning
			)
		case .failed(let name, let reason, let detail):
			let title = name.map { [CatalogFormat.mediaUploadFailedTitle(fileName: $0)] } ?? []
			let lines = title + failureLines(reason: reason, detail: detail)
			self.init(ending: lines[0], Array(lines.dropFirst()), "exclamationmark.triangle.fill", .error)
		case .notSignedIn:
			self.init(
				ending: CatalogText.mediaUploadNotSignedIn.text, [], "person.crop.circle.badge.exclamationmark", .error
			)
		case .storageUnavailable(let status):
			self.init(
				ending: CatalogFormat.shareSheetStorageUnavailable(status: status), [], "exclamationmark.triangle.fill", .error
			)
		case .cancelled:
			return nil
		}
	}

	private init(
		title: String, captions: [String], activity: Activity, canCancel: Bool = false, canClose: Bool = true
	) {
		self.title = title
		self.captions = captions
		self.activity = activity
		self.canCancel = canCancel
		self.canClose = canClose
	}

	private init(
		ending title: String, _ captions: [String], _ symbol: String, _ tone: ShareStatusTone, staysUntilClosed: Bool = true
	) {
		self.init(title: title, captions: captions, activity: .symbol(symbol, tone))
		self.staysUntilClosed = staysUntilClosed
		announcement = ([title] + captions).joined(separator: "\n")
	}

	private static func fetching(_ fraction: Double?) -> Activity {
		guard let fraction, fraction > 0, fraction < 1 else { return .spinner }
		return .bar(fraction, spoken: CatalogFormat.mediaUploadUploadingPercent(percentage: Int(fraction * 100)))
	}
}

func progressLines(sent: Int, total: Int) -> [String] {
	let formatter = ByteCountFormatter()
	formatter.countStyle = .binary
	formatter.allowsNonnumericFormatting = false
	return [
		CatalogFormat.mediaUploadUploadingPercent(percentage: sent * 100 / max(1, total)),
		CatalogFormat.mediaUploadUploadingSizes(
			sent: formatter.string(fromByteCount: Int64(sent)), total: formatter.string(fromByteCount: Int64(total))
		),
	]
}

func failureLines(reason: MediaUploadFailureReason, detail: String?) -> [String] {
	switch reason {
	case .refused: return [detail ?? CatalogText.mediaUploadFailureRefused.text]
	case .unsupportedType: return [CatalogText.mediaUploadFailureUnsupportedType.text, detail].compactMap { $0 }
	case .tooLarge: return [detail.map { CatalogFormat.mediaUploadFailureTooLarge(limit: $0) }].compactMap { $0 }
	case .tooLong: return [CatalogText.mediaUploadFailureTooLong.text, detail].compactMap { $0 }
	case .empty: return [CatalogText.mediaUploadFailureEmpty.text]
	case .noSpace: return [CatalogText.mediaUploadFailureNoSpace.text]
	case .fileUnreadable: return [CatalogText.mediaUploadFailureFileUnreadable.text]
	case .noUploadLink: return [CatalogText.mediaUploadFailureNoUploadLink.text]
	case .shareAgain: return [CatalogText.mediaUploadFailureShareAgain.text]
	case .signInAgain: return [CatalogText.mediaUploadFailureSignInAgain.text]
	case .mayAlreadyBeSaved: return [CatalogText.mediaUploadFailureMayAlreadyBeSaved.text]
	}
}

import Foundation

/// The visual tone of a share-sheet status, mapped to a brand colour at the
/// UIKit boundary. Kept UIKit-free so the outcome→status mapping stays a pure,
/// testable value.
enum ShareStatusTone: Equatable {
	case success
	case warning
	case error
}

/// What the share-sheet shell shows for a save outcome: the message text, an SF
/// Symbol name, and a tone. Lifted out of `ShareViewController` so the whole
/// mapping — including joining a refusal's messages and choosing error vs.
/// warning from their kinds — is a pure value the tests exercise directly; the
/// controller only paints it.
struct ShareStatusPresentation: Equatable {
	let message: String
	let subtitle: String?
	let symbol: String
	let tone: ShareStatusTone

	private static func footnote(messages: [ServerMessage]) -> String? {
		messages.isEmpty ? nil : messages.map(\.plainText).joined(separator: "\n")
	}

	init(outcome: SaveSharedOutcome) {
		switch outcome {
		case .saved(let messages):
			message = CatalogText.shareSheetSaved.text
			subtitle = ShareStatusPresentation.footnote(messages: messages)
			symbol = "checkmark.circle.fill"
			tone = .success
		case .savedAwaitingUpload(let messages):
			message = CatalogText.shareSheetSaved.text
			subtitle = ShareStatusPresentation.footnote(messages: messages)
			symbol = "checkmark.circle.fill"
			tone = .success
		case .notLoggedIn:
			message = CatalogText.shareSheetNotSignedIn.text
			subtitle = nil
			symbol = "person.crop.circle.badge.exclamationmark"
			tone = .warning
		case .storageUnavailable(let status):
			message = CatalogFormat.shareSheetStorageUnavailable(status: status)
			subtitle = nil
			symbol = "exclamationmark.triangle.fill"
			tone = .error
		case .noLink:
			message = CatalogText.shareSheetNoLink.text
			subtitle = nil
			symbol = "link"
			tone = .warning
		case .pdfNeedsLink:
			message = CatalogText.shareSheetPdfWithoutLinkTitle.text
			subtitle = CatalogText.shareSheetPdfWithoutLinkDetail.text
			symbol = "doc"
			tone = .warning
		case .noSaveAction:
			message = CatalogText.shareSheetNoSaveAction.text
			subtitle = nil
			symbol = "exclamationmark.triangle.fill"
			tone = .error
		case .refused(let messages):
			let serverCopy = messages.map(\.plainText).joined(separator: "\n")
			message = serverCopy.isEmpty ? CatalogText.shareSheetRefusedFallback.text : serverCopy
			subtitle = nil
			symbol = "lock.fill"
			tone = messages.contains { $0.kind == .error } ? .error : .warning
		case .dailySaveLimitReached(let limitMessage):
			message = limitMessage
			subtitle = nil
			symbol = "lock.fill"
			tone = .warning
		case .failed(let failureMessage):
			message = failureMessage
			subtitle = nil
			symbol = "exclamationmark.triangle.fill"
			tone = .error
		}
	}
}

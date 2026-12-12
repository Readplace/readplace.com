import Foundation

enum CaptureEnding: Equatable {
	case copied
	case notCopied
}

enum HealBlockedOutcome: Equatable {
	case healed
	case captureWasEmpty
	case noSaveContentAction
	case pageNotServed

	var ending: CaptureEnding {
		switch self {
		case .healed:
			return .copied
		case .captureWasEmpty, .noSaveContentAction, .pageNotServed:
			return .notCopied
		}
	}

	var failureText: String? {
		switch self {
		case .healed:
			return nil
		case .captureWasEmpty:
			return CatalogText.healCaptureWasEmpty.text
		case .noSaveContentAction:
			return CatalogText.healNoSaveContentAction.text
		case .pageNotServed:
			return CatalogText.healPageNotServed.text
		}
	}
}

@MainActor
struct HealBlockedArticle {
	let api: ReadplaceAPI
	let captor: HTMLCapturing

	func run(url: URL, trigger: CaptureTrigger) async throws -> HealBlockedOutcome {
		let captured = await captor.capture(url: url)
		guard let html = captured.rawHtml, !html.isEmpty else { return .captureWasEmpty }
		guard captured.servedArticle else { return .pageNotServed }
		let page = try await api.loadReadlist()
		guard let action = page.action(named: "save-content") else { return .noSaveContentAction }
		try await api.saveContent(
			action: action,
			form: saveContentForm(url: url, bytes: Data(html.utf8), mediaType: "text/html", title: captured.title, captureTrigger: trigger),
			attachment: true
		)
		return .healed
	}
}

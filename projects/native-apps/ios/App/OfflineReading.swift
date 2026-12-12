import Foundation
import SwiftUI
import WebKit

enum OfflineReading {
	static let bannerText = CatalogText.offlineBanner.text

	static let emptyListText = CatalogText.offlineEmptyList.text

	static let listProcessingText =
		CatalogText.offlineListProcessing.text

	static let listUnavailableText =
		CatalogText.offlineListUnavailable.text

	static let readerProcessingText =
		CatalogText.offlineReaderProcessing.text

	static let readerUnavailableText = CatalogText.offlineReaderUnavailable.text

	static func listContentBannerText(states: Set<ContentState>) -> String? {
		let texts = [
			states.contains(.processing) ? listProcessingText : nil,
			states.contains(.unavailable) ? listUnavailableText : nil,
		].compactMap { $0 }
		return texts.isEmpty ? nil : texts.joined(separator: "\n")
	}

	static func readerContentBannerText(for state: ContentState?) -> String? {
		switch state {
		case .processing: return readerProcessingText
		case .unavailable: return readerUnavailableText
		case .available, nil: return nil
		}
	}

	static let downloadControlTint: Color? = nil

	static func isTransportFailure(_ error: Error) -> Bool {
		if case OAuthError.refreshUnreachable(let underlying) = error { return isTransportFailure(underlying) }
		guard let urlError = error as? URLError else { return false }
		return urlError.code != .cancelled
	}

	static func cachePolicy(offline: Bool) -> URLRequest.CachePolicy {
		offline ? .returnCacheDataElseLoad : .useProtocolCachePolicy
	}

	static func userScripts(for policy: URLRequest.CachePolicy) -> [WKUserScript] {
		guard policy == cachePolicy(offline: true) else { return [] }
		return [WKUserScript(source: eagerImages, injectionTime: .atDocumentEnd, forMainFrameOnly: true)]
	}

	private static let eagerImages =
		"document.querySelectorAll('img[loading=\"lazy\"]').forEach(function (image) { image.loading = 'eager'; });"
}

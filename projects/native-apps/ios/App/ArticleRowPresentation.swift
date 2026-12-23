import SwiftUI

enum ArticleRowVia: Equatable {
	case text(String)
	case sourceEmail(label: String, link: SirenLink)

	static let openSourceEmailLabel = CatalogText.articleRowOpenSourceEmail.text

	init?(article: Article, isOffline: Bool) {
		guard let label = article.via?.label, article.processing == nil else { return nil }
		if let link = article.sourceEmailLink, !isOffline {
			self = .sourceEmail(label: label, link: link)
		} else {
			self = .text(label)
		}
	}

	var sourceEmailLink: SirenLink? {
		guard case let .sourceEmail(_, link) = self else { return nil }
		return link
	}
}

struct ArticleRowPresentation: Equatable {
	enum Marker: Equatable {
		case unreadDot
		case readCheck
	}

	static let thumbnailSize = CGSize(width: 72, height: 54)
	static let thumbnailCornerRadius: CGFloat = 8
	static let viaTapOutset: CGFloat = 8
	static let offlineBadgeLabel = CatalogText.articleRowSavedOffline.text

	let marker: Marker
	let markerColor: Color
	let statusLabel: String
	let titleColor: Color
	let fill: Color
	let metaText: String?
	let showsOfflineBadge: Bool
	let processingLabel: String?
	let noticeText: String?
	let via: ArticleRowVia?
	private let estimate: CrawlEstimate?
	private let processingReceivedAt: Date?

	init(
		isRead: Bool,
		readTimeLabel: String?,
		savedAt: Date?,
		now: Date,
		locale: Locale,
		isAvailableOffline: Bool,
		processing: ArticleProcessing? = nil,
		processingReceivedAt: Date? = nil,
		notice: String? = nil,
		via: ArticleRowVia? = nil
	) {
		marker = isRead ? .readCheck : .unreadDot
		markerColor = isRead ? .brandSuccessText : .brandPrimaryText
		statusLabel = isRead ? CatalogText.articleRowStatusRead.text : CatalogText.articleRowStatusUnread.text
		titleColor = isRead ? .brandTextSecondary : .brandTextPrimary
		fill = isRead ? .brandCard : .brandSecondary
		let savedLabel = savedAt.map { Self.savedLabel(savedAt: $0, now: now, locale: locale) }
		let parts = [readTimeLabel, savedLabel].compactMap { $0 }.filter { !$0.isEmpty }
		metaText = parts.isEmpty || processing != nil ? nil : parts.joined(separator: " · ")
		showsOfflineBadge = isAvailableOffline
		processingLabel = processing?.label
		noticeText = notice
		self.via = via
		estimate = processing?.estimate
		self.processingReceivedAt = processingReceivedAt
	}

	func estimateText(now: Date) -> String? {
		guard let estimate, let processingReceivedAt else { return nil }
		let elapsed = max(0, Int(now.timeIntervalSince(processingReceivedAt).rounded(.down)))
		switch estimate {
		case let .quiet(revealInSeconds, seconds):
			return elapsed < revealInSeconds ? nil : Self.remainingLabel(seconds - elapsed)
		case let .counting(seconds):
			return Self.remainingLabel(seconds - elapsed)
		case .almostThere:
			return Self.almostThereLabel
		}
	}

	private static let almostThereLabel = CatalogText.articleRowEstimateAlmostThere.text

	private static func savedLabel(savedAt: Date, now: Date, locale: Locale) -> String {
		let formatter = RelativeDateTimeFormatter()
		formatter.unitsStyle = .abbreviated
		formatter.locale = locale
		return formatter.localizedString(for: savedAt, relativeTo: now)
	}

	private static func remainingLabel(_ seconds: Int) -> String {
		seconds > 0 ? CatalogFormat.articleRowEstimateRemaining(seconds: seconds) : almostThereLabel
	}
}

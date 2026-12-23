import SwiftUI

struct ArticleRow: View {
	let article: Article
	let edge: ListingPanelEdge
	let isAvailableOffline: Bool
	let processingReceivedAt: Date?
	let isOffline: Bool
	let openSourceEmail: (SirenLink) -> Void
	@ScaledMetric(relativeTo: .caption) private var dotSize: CGFloat = 8

	var body: some View {
		TimelineView(.everyMinute) { context in
			card(now: context.date)
		}
		.listRowInsets(edge.rowInsets)
		.listRowSeparator(.hidden)
		.listRowBackground(Color.clear)
	}

	@ViewBuilder
	private func card(now: Date) -> some View {
		let presentation = ArticleRowPresentation(
			isRead: article.isRead,
			readTimeLabel: article.readTimeLabel,
			savedAt: article.savedAt,
			now: now,
			locale: .autoupdatingCurrent,
			isAvailableOffline: isAvailableOffline,
			processing: article.processing,
			processingReceivedAt: processingReceivedAt,
			notice: article.notice,
			via: ArticleRowVia(article: article, isOffline: isOffline)
		)
		VStack(alignment: .leading, spacing: 8) {
			HStack(spacing: 8) {
				marker(presentation)

				if let metaText = presentation.metaText {
					Text(metaText)
						.font(.caption)
						.foregroundStyle(Color.brandTextSecondary)
						.lineLimit(1)
				}

				if let processingLabel = presentation.processingLabel {
					ProgressView()
						.controlSize(.mini)
					Text(processingLabel)
						.font(.caption)
						.foregroundStyle(Color.brandTextSecondary)
						.lineLimit(1)
					TimelineView(.periodic(from: .now, by: 1)) { context in
						if let estimateText = presentation.estimateText(now: context.date) {
							Text(estimateText)
								.font(.caption)
								.foregroundStyle(Color.brandTextSecondary)
								.lineLimit(1)
						}
					}
				}

				if presentation.showsOfflineBadge {
					HStack(spacing: 4) {
						Text(ArticleRowPresentation.offlineBadgeLabel)
							.foregroundStyle(Color.brandTextPrimary)
						Image(systemName: "checkmark")
							.foregroundStyle(Color.brandSuccessText)
					}
					.font(.caption2.weight(.semibold))
					.padding(.horizontal, 8)
					.padding(.vertical, 2)
					.background(Color.brandSuccess.opacity(0.12), in: Capsule())
					.overlay(Capsule().strokeBorder(Color.brandSuccess, lineWidth: 1))
					.accessibilityElement(children: .ignore)
					.accessibilityLabel(ArticleRowPresentation.offlineBadgeLabel)
				}
			}

			HStack(alignment: .top, spacing: 0) {
				VStack(alignment: .leading, spacing: 4) {
					Text(article.title)
						.font(.subheadline.weight(.bold))
						.foregroundStyle(presentation.titleColor)
						.lineLimit(2)

					if let noticeText = presentation.noticeText {
						Text(noticeText)
							.font(.caption)
							.foregroundStyle(Color.brandTextSecondary)
							.lineLimit(1)
					}

					if let excerpt = article.excerpt, !excerpt.isEmpty {
						Text(excerpt)
							.font(.subheadline)
							.foregroundStyle(Color.brandTextSecondary)
							.lineLimit(2)
					}

					if let via = presentation.via {
						viaLine(via)
					}
				}
				.frame(maxWidth: .infinity, alignment: .leading)

				if let imageURL = article.imageURL {
					thumbnail(imageURL)
				}
			}
		}
		.padding(12)
		.background(presentation.fill, in: edge.fillShape)
		.padding(edge.borderInsets)
		.background(Color.brandBorder, in: edge.borderShape)
	}

	@ViewBuilder
	private func marker(_ presentation: ArticleRowPresentation) -> some View {
		switch presentation.marker {
		case .unreadDot:
			Circle()
				.fill(presentation.markerColor)
				.frame(width: dotSize, height: dotSize)
				.accessibilityLabel(presentation.statusLabel)
		case .readCheck:
			Image(systemName: "checkmark")
				.font(.caption.weight(.semibold))
				.foregroundStyle(presentation.markerColor)
				.accessibilityLabel(presentation.statusLabel)
		}
	}

	@ViewBuilder
	private func viaLine(_ via: ArticleRowVia) -> some View {
		switch via {
		case let .text(label):
			Text(label)
				.font(.caption)
				.foregroundStyle(Color.brandTextSecondary)
				.fixedSize(horizontal: false, vertical: true)
		case let .sourceEmail(label, link):
			Button {
				openSourceEmail(link)
			} label: {
				Text(label)
					.font(.caption)
					.underline()
					.foregroundStyle(Color.brandPrimaryText)
					.multilineTextAlignment(.leading)
					.fixedSize(horizontal: false, vertical: true)
					.padding(.vertical, ArticleRowPresentation.viaTapOutset)
					.contentShape(Rectangle())
			}
			.buttonStyle(.borderless)
			.padding(.vertical, -ArticleRowPresentation.viaTapOutset)
		}
	}

	private func thumbnail(_ url: URL) -> some View {
		AsyncImage(url: url) { phase in
			switch phase {
			case .success(let image):
				image
					.resizable()
					.aspectRatio(contentMode: .fill)
					.frame(width: ArticleRowPresentation.thumbnailSize.width, height: ArticleRowPresentation.thumbnailSize.height)
					.clipShape(RoundedRectangle(cornerRadius: ArticleRowPresentation.thumbnailCornerRadius))
					.padding(.leading, 12)
			case .failure:
				EmptyView()
			default:
				Color.clear
					.frame(width: ArticleRowPresentation.thumbnailSize.width, height: ArticleRowPresentation.thumbnailSize.height)
					.padding(.leading, 12)
			}
		}
	}
}

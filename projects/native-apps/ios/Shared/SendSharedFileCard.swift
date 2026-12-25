import UIKit

@MainActor
final class SendSharedFileCard {
	private static let touchTargetFloor = 44.0
	private static let barHeight = 6.0

	let view = UIView()
	let card = UIView()
	let scroll = UIScrollView()
	let iconView = UIImageView()
	let spinner = UIActivityIndicatorView(style: .large)
	let titleLabel = UILabel()
	let bar = UIProgressView(progressViewStyle: .default)
	let captionLabel = UILabel()
	let cancelButton = UIButton(type: .custom)
	let closeButton = UIButton(type: .close)

	private let onCancel: () -> Void
	private let onClose: () -> Void
	private let announce: (String) -> Void
	private var announced: String?

	init(onCancel: @escaping () -> Void, onClose: @escaping () -> Void, announce: @escaping (String) -> Void) {
		self.onCancel = onCancel
		self.onClose = onClose
		self.announce = announce
		buildCard()
	}

	func show(_ status: SendSharedFilePresentation) {
		titleLabel.text = status.title
		captionLabel.text = status.captions.joined(separator: "\n")
		captionLabel.isHidden = status.captions.isEmpty
		cancelButton.isHidden = !status.canCancel
		closeButton.isHidden = !status.canClose
		show(status.activity, titled: status.title)
		guard let announcement = status.announcement, announcement != announced else { return }
		announced = announcement
		announce(announcement)
	}

	private func show(_ activity: SendSharedFilePresentation.Activity, titled title: String) {
		iconView.isHidden = true
		spinner.isHidden = true
		bar.isHidden = true
		switch activity {
		case .spinner:
			spinner.isHidden = false
			spinner.startAnimating()
		case .bar(let fraction, let spoken):
			bar.isHidden = false
			bar.progress = Float(fraction)
			bar.accessibilityLabel = title
			bar.accessibilityValue = spoken
		case .symbol(let name, let tone):
			iconView.isHidden = false
			iconView.image = UIImage(systemName: name)
			iconView.tintColor = tone.iconTint
		}
	}

	private func buildCard() {
		card.translatesAutoresizingMaskIntoConstraints = false
		card.backgroundColor = .brandSurface
		card.layer.cornerRadius = 16
		view.addSubview(card)

		iconView.contentMode = .scaleAspectFit
		iconView.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 40)
		spinner.color = .brandTextSecondary
		style(titleLabel, .headline, .brandTextPrimary)
		style(captionLabel, .footnote, .brandTextSecondary)

		bar.trackTintColor = BrandColor.border
		bar.progressTintColor = BrandColor.success
		bar.layer.cornerRadius = Self.barHeight / 2
		bar.clipsToBounds = true

		let details = UIStackView(arrangedSubviews: [iconView, spinner, titleLabel, bar, captionLabel])
		details.translatesAutoresizingMaskIntoConstraints = false
		details.axis = .vertical
		details.alignment = .fill
		details.spacing = 16
		details.setCustomSpacing(4, after: titleLabel)
		details.setCustomSpacing(12, after: bar)

		scroll.translatesAutoresizingMaskIntoConstraints = false
		scroll.addSubview(details)

		var configuration = UIButton.Configuration.plain()
		configuration.title = CatalogText.mediaUploadCancel.text
		configuration.baseForegroundColor = BrandColor.primaryText
		cancelButton.configuration = configuration
		cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
		closeButton.translatesAutoresizingMaskIntoConstraints = false
		closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)

		let content = UIStackView(arrangedSubviews: [scroll, cancelButton])
		content.translatesAutoresizingMaskIntoConstraints = false
		content.axis = .vertical
		content.alignment = .fill
		content.spacing = 8
		card.addSubview(content)
		card.addSubview(closeButton)
		constrain(content: content, details: details)
	}

	private func style(_ label: UILabel, _ font: UIFont.TextStyle, _ colour: UIColor) {
		label.font = .preferredFont(forTextStyle: font)
		label.adjustsFontForContentSizeCategory = true
		label.textColor = colour
		label.numberOfLines = 0
		label.textAlignment = .center
	}

	private func constrain(content: UIStackView, details: UIStackView) {
		let preferredWidth = card.widthAnchor.constraint(equalToConstant: 340)
		preferredWidth.priority = .defaultHigh
		let detailsHug = scroll.heightAnchor.constraint(equalTo: details.heightAnchor)
		detailsHug.priority = .defaultLow
		let buttonHeight = cancelButton.heightAnchor.constraint(greaterThanOrEqualToConstant: Self.touchTargetFloor)
		buttonHeight.priority = .defaultHigh
		let iconHeight = iconView.heightAnchor.constraint(equalToConstant: 44)
		iconHeight.priority = UILayoutPriority(999)
		let barHeight = bar.heightAnchor.constraint(equalToConstant: Self.barHeight)
		barHeight.priority = UILayoutPriority(999)

		let safe = view.safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			card.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
			card.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
			card.leadingAnchor.constraint(greaterThanOrEqualTo: safe.leadingAnchor, constant: 16),
			card.trailingAnchor.constraint(lessThanOrEqualTo: safe.trailingAnchor, constant: -16),
			card.topAnchor.constraint(greaterThanOrEqualTo: safe.topAnchor, constant: 16),
			card.bottomAnchor.constraint(lessThanOrEqualTo: safe.bottomAnchor, constant: -16),
			preferredWidth,

			content.topAnchor.constraint(equalTo: card.topAnchor, constant: 48),
			content.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -24),
			content.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 24),
			content.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -24),

			details.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
			details.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
			details.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
			details.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
			details.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
			detailsHug,

			iconHeight,
			barHeight,
			buttonHeight,
			closeButton.topAnchor.constraint(equalTo: card.topAnchor, constant: 4),
			closeButton.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -4),
			closeButton.widthAnchor.constraint(equalToConstant: Self.touchTargetFloor),
			closeButton.heightAnchor.constraint(equalToConstant: Self.touchTargetFloor),
		])
	}

	@objc private func cancelTapped() {
		onCancel()
	}

	@objc private func closeTapped() {
		onClose()
	}
}

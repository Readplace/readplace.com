import UIKit

@MainActor
final class ShareStatusCard {
	let card = UIView()
	let iconView = UIImageView()
	let spinner = UIActivityIndicatorView(style: .large)
	let statusLabel = UILabel()
	let noticeLabel = UILabel()
	let titleGroup = UIStackView()
	let relatedButton = UIButton(type: .custom)
	let closeButton = UIButton(type: .close)

	func mount(in view: UIView) {
		card.translatesAutoresizingMaskIntoConstraints = false
		card.backgroundColor = .brandSurface
		card.layer.cornerRadius = 16
		view.addSubview(card)

		iconView.translatesAutoresizingMaskIntoConstraints = false
		iconView.contentMode = .scaleAspectFit
		iconView.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 40)
		iconView.isHidden = true

		spinner.translatesAutoresizingMaskIntoConstraints = false
		spinner.startAnimating()
		spinner.color = .brandTextSecondary

		statusLabel.translatesAutoresizingMaskIntoConstraints = false
		statusLabel.text = CatalogText.shareSheetPreparing.text
		statusLabel.font = .preferredFont(forTextStyle: .headline)
		statusLabel.textColor = .brandTextPrimary
		statusLabel.numberOfLines = 0
		statusLabel.textAlignment = .center

		noticeLabel.translatesAutoresizingMaskIntoConstraints = false
		noticeLabel.font = .preferredFont(forTextStyle: .footnote)
		noticeLabel.textColor = .brandTextSecondary
		noticeLabel.numberOfLines = 0
		noticeLabel.textAlignment = .center
		noticeLabel.isHidden = true

		// The title and its caption sit as a tight pair (a 4pt gap), set apart from
		// the icon and spinner by the main stack's larger spacing.
		titleGroup.addArrangedSubview(statusLabel)
		titleGroup.addArrangedSubview(noticeLabel)
		titleGroup.translatesAutoresizingMaskIntoConstraints = false
		titleGroup.axis = .vertical
		titleGroup.alignment = .center
		titleGroup.spacing = 4

		var button = UIButton.Configuration.filled()
		button.baseBackgroundColor = BrandColor.primaryFill
		button.baseForegroundColor = .white
		button.cornerStyle = .medium
		button.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 24, bottom: 12, trailing: 24)
		relatedButton.configuration = button
		relatedButton.isHidden = true
		closeButton.translatesAutoresizingMaskIntoConstraints = false
		closeButton.isHidden = true

		let stack = UIStackView(arrangedSubviews: [iconView, spinner, titleGroup, relatedButton])
		stack.translatesAutoresizingMaskIntoConstraints = false
		stack.axis = .vertical
		stack.alignment = .center
		stack.spacing = 16
		card.addSubview(stack)
		card.addSubview(closeButton)
		let minimumHeight = relatedButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
		minimumHeight.priority = .defaultHigh

		NSLayoutConstraint.activate([
			card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
			card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
			card.widthAnchor.constraint(equalToConstant: 260),

			stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 28),
			stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -28),
			stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 24),
			stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -24),

			iconView.heightAnchor.constraint(equalToConstant: 44),
			closeButton.topAnchor.constraint(equalTo: card.topAnchor, constant: 4),
			closeButton.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -4),
			closeButton.widthAnchor.constraint(equalToConstant: 44),
			closeButton.heightAnchor.constraint(equalToConstant: 44),
			minimumHeight,
			relatedButton.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor),
		])
	}

	func setStatus(_ text: String) {
		statusLabel.text = text
		iconView.isHidden = true
		spinner.isHidden = false
		spinner.startAnimating()
	}

	func paint(_ outcome: SaveSharedOutcome, related: ShareRelatedLink?) {
		let status = ShareStatusPresentation(outcome: outcome)
		spinner.stopAnimating()
		spinner.isHidden = true
		iconView.image = UIImage(systemName: status.symbol)
		iconView.tintColor = status.tone.iconTint
		iconView.isHidden = false
		statusLabel.text = status.message
		noticeLabel.text = status.subtitle
		noticeLabel.isHidden = status.subtitle == nil
		relatedButton.configuration?.title = related?.title
		relatedButton.isHidden = related == nil
		closeButton.isHidden = related == nil
	}
}

import SwiftUI

struct MediaUploadRow: Equatable {
	enum Control: CaseIterable {
		case tryAgain
		case dismiss
		case cancel

		var title: String {
			switch self {
			case .tryAgain: return CatalogText.mediaUploadTryAgain.text
			case .dismiss: return CatalogText.mediaUploadDismiss.text
			case .cancel: return CatalogText.mediaUploadCancel.text
			}
		}
	}

	let title: String
	var lines: [String] = []
	var fraction: Double?
	var controls: [Control] = []

	init(_ upload: MediaUpload) {
		let job = upload.job
		let uploading = CatalogFormat.mediaUploadUploadingTitle(fileName: job.fileName)
		if let failure = job.failure {
			title = CatalogFormat.mediaUploadFailedTitle(fileName: job.fileName)
			lines = failureLines(reason: failure.reason, detail: failure.detail)
			controls = failure.canRetry ? [.tryAgain, .dismiss] : [.dismiss]
		} else if !job.canBeDiscarded {
			title = CatalogText.shareSheetSaving.text
			lines = [job.fileName]
		} else if job.state == .copying {
			title = CatalogText.shareSheetPreparing.text
			lines = [job.fileName]
		} else if job.state == .copied || job.nextTryAt != nil {
			title = CatalogText.mediaUploadWaiting.text
			lines = [job.fileName]
			controls = [.cancel]
		} else if let sent = upload.fraction {
			title = uploading
			lines = progressLines(sent: job.bytesSent(sent), total: job.byteLength)
			fraction = sent
			controls = [.cancel]
		} else {
			title = uploading
			controls = [.cancel]
		}
	}
}

extension ResumeMediaUploads {
	func answer(_ control: MediaUploadRow.Control, on id: MediaUploadId) {
		switch control {
		case .tryAgain: tryAgain(id)
		case .dismiss, .cancel: discard(id)
		}
	}
}

struct MediaUploadsStrip: View {
	let uploads: [MediaUpload]
	let onTap: (MediaUploadRow.Control, MediaUploadId) -> Void

	var body: some View {
		VStack(spacing: 0) {
			ForEach(uploads) { upload in
				MediaUploadRowView(row: MediaUploadRow(upload), fileName: upload.job.fileName) { action($0, on: upload) }
			}
		}
		.background(Color.brandSurface.ignoresSafeArea())
	}

	func action(_ control: MediaUploadRow.Control, on upload: MediaUpload) -> () -> Void {
		{ onTap(control, upload.id) }
	}
}

private struct MediaUploadRowView: View {
	let row: MediaUploadRow
	let fileName: String
	let action: (MediaUploadRow.Control) -> () -> Void

	var body: some View {
		VStack(alignment: .leading, spacing: 4) {
			Text(row.title)
			if let fraction = row.fraction {
				ProgressView(value: fraction)
					.progressViewStyle(PillProgressStyle(fraction: fraction))
					.accessibilityElement(children: .ignore)
					.accessibilityLabel(row.title)
					.accessibilityValue(row.lines[0])
			}
			ForEach(row.lines, id: \.self) { Text($0) }
			HStack(spacing: 24) {
				ForEach(row.controls, id: \.self) { control in
					Button(action: action(control)) {
						Text(control.title).frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(Rectangle())
					}
					.fontWeight(.semibold)
					.buttonStyle(.borderless)
					.accessibilityHint(fileName)
				}
			}
		}
		.font(.footnote)
		.foregroundStyle(Color.brandTextSecondary)
		.frame(maxWidth: .infinity, alignment: .leading)
		.padding(.horizontal, ListingPanelEdge.gutter)
		.padding(.vertical, 8)
	}
}

private struct PillProgressStyle: ProgressViewStyle {
	let fraction: Double

	func makeBody(configuration: Configuration) -> some View {
		GeometryReader { area in
			Capsule().fill(Color.brandBorder)
			Capsule()
				.fill(Color.brandSuccess)
				.frame(width: area.size.width * fraction)
		}
		.frame(height: 6)
	}
}

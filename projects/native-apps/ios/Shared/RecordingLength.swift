import AVFoundation

enum RecordingLength {
	static func read(_ file: URL) async -> TimeInterval? {
		let asset = AVURLAsset(url: file, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
		guard let duration = try? await asset.load(.duration), duration.isNumeric else { return nil }
		return duration.seconds
	}
}

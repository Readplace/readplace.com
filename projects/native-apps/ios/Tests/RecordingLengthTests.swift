import AVFoundation
import XCTest
@testable import Readplace

final class RecordingLengthTests: XCTestCase {
	func testReadsTheLengthOfARealRecording() async throws {
		let recording = TestSupport.temporaryContainer().appendingPathComponent("talk.m4a")
		try record(seconds: 2, to: recording)

		let length = await RecordingLength.read(recording)

		XCTAssertEqual(try XCTUnwrap(length), 2, accuracy: 0.1)
	}

	func testAFileThatIsNotARecordingHasNoLength() async throws {
		let text = TestSupport.temporaryContainer().appendingPathComponent("talk.m4a")
		try Data("not audio".utf8).write(to: text)

		let length = await RecordingLength.read(text)

		XCTAssertEqual(length, nil)
	}

	private func record(seconds: Double, to url: URL) throws {
		let settings: [String: Any] = [
			AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1,
		]
		let file = try AVAudioFile(forWriting: url, settings: settings)
		let frames = AVAudioFrameCount(seconds * file.processingFormat.sampleRate)
		let silence = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames))
		silence.frameLength = frames
		try file.write(from: silence)
	}
}

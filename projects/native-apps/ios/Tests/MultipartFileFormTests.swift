import XCTest
@testable import Readplace

final class MultipartFileFormTests: XCTestCase {
	private let folder = TestSupport.temporaryContainer()
	private let textParts = [
		MultipartForm.TextPart(name: "key", value: "pending/one"),
		MultipartForm.TextPart(name: "Policy", value: "signed"),
	]

	private var body: URL { folder.appendingPathComponent("body.multipart") }

	private func form(content: Data) throws -> MultipartFileForm {
		let file = folder.appendingPathComponent("source.epub")
		try content.write(to: file)
		return MultipartFileForm(boundary: "BOUNDARY", textParts: textParts, fileFieldName: "file", file: file)
	}

	private func assertSameBytesAsInMemory(_ content: Data, line: UInt = #line) throws {
		let onDisk = try form(content: content)
		let inMemory = MultipartForm(
			boundary: "BOUNDARY",
			textParts: textParts,
			filePart: MultipartForm.FilePart(name: "file", filename: "upload", bytes: content)
		)

		try onDisk.write(to: body)

		XCTAssertTrue(try Data(contentsOf: body) == inMemory.body, "the two bodies differ", line: line)
		XCTAssertEqual(onDisk.contentType, inMemory.contentType, line: line)
	}

	func testAFileOnDiskGivesTheSameBytesAsTheSameContentInMemory() throws {
		try assertSameBytesAsInMemory(Data([0x00, 0xFF, 0x0D, 0x0A, 0x2D, 0x2D]))
	}

	func testCopiesAFileOfExactlyOneChunk() throws {
		try assertSameBytesAsInMemory(Data(repeating: 0x41, count: MultipartFileForm.chunkBytes))
	}

	func testCopiesAFileLargerThanOneChunk() throws {
		try assertSameBytesAsInMemory(Data(repeating: 0x41, count: MultipartFileForm.chunkBytes) + Data("tail".utf8))
	}

	func testAMissingFileThrowsAndLeavesNoBody() {
		let missing = MultipartFileForm(
			boundary: "BOUNDARY", textParts: textParts, fileFieldName: "file", file: folder.appendingPathComponent("gone.epub")
		)

		XCTAssertThrowsError(try missing.write(to: body)) { error in
			XCTAssertEqual((error as? CocoaError)?.code, .fileReadNoSuchFile)
		}
		XCTAssertFalse(FileManager.default.fileExists(atPath: body.path))
	}

	func testACancelledCopyLeavesNoBody() async throws {
		let form = try form(content: Data(repeating: 0x41, count: 64))
		let body = body
		let copy = Task {
			withUnsafeCurrentTask { $0?.cancel() }
			try form.write(to: body)
		}

		do {
			try await copy.value
			XCTFail("a cancelled copy must not finish")
		} catch {
			XCTAssertTrue(error is CancellationError, "got \(error)")
		}
		XCTAssertFalse(FileManager.default.fileExists(atPath: body.path))
	}
}

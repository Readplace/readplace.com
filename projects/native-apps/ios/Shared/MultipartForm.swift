import Foundation

/// A `multipart/form-data` body — the text parts, then one file part — in the
/// order the server's parser expects. Kept apart from any request so the body can
/// be written straight to disk: the share extension hands the background session
/// a file, and never holds a second copy of the content in a memory budget that
/// cannot afford one.
struct MultipartForm {
	struct TextPart: Equatable {
		let name: String
		let value: String
	}

	/// The `filename` attribute is what makes the server treat this part as a file
	/// rather than a text field.
	struct FilePart: Equatable {
		let name: String
		let filename: String
		let bytes: Data
	}

	let boundary: String
	let textParts: [TextPart]
	let filePart: FilePart

	var contentType: String { "multipart/form-data; boundary=\(boundary)" }

	var body: Data { framing.preamble + filePart.bytes + framing.epilogue }

	/// Writes the body around `filePart.bytes` rather than into a buffer that
	/// duplicates them — the whole reason the body is file-backed.
	func write(to url: URL) throws {
		FileManager.default.createFile(atPath: url.path, contents: nil)
		let handle = try FileHandle(forWritingTo: url)
		defer { try? handle.close() }
		try handle.write(contentsOf: framing.preamble)
		try handle.write(contentsOf: filePart.bytes)
		try handle.write(contentsOf: framing.epilogue)
	}

	private var framing: MultipartFraming {
		MultipartFraming(boundary: boundary, textParts: textParts, fileFieldName: filePart.name, filename: filePart.filename)
	}
}

struct MultipartFileForm {
	static let chunkBytes = 1024 * 1024

	let boundary: String
	let textParts: [MultipartForm.TextPart]
	let fileFieldName: String
	let file: URL

	var contentType: String { "multipart/form-data; boundary=\(boundary)" }

	func write(to url: URL) throws {
		let framing = MultipartFraming(boundary: boundary, textParts: textParts, fileFieldName: fileFieldName, filename: "upload")
		do {
			let source = try FileHandle(forReadingFrom: file)
			defer { try? source.close() }
			try Data().write(to: url)
			let body = try FileHandle(forWritingTo: url)
			defer { try? body.close() }
			try body.write(contentsOf: framing.preamble)
			while try copyChunk(from: source, to: body) {}
			try body.write(contentsOf: framing.epilogue)
		} catch {
			try? FileManager.default.removeItem(at: url)
			throw error
		}
	}

	func writeOffMainActor(to url: URL) async throws { try write(to: url) }

	private func copyChunk(from source: FileHandle, to body: FileHandle) throws -> Bool {
		try Task.checkCancellation()
		return try autoreleasepool {
			guard let chunk = try source.read(upToCount: Self.chunkBytes), !chunk.isEmpty else { return false }
			try body.write(contentsOf: chunk)
			return true
		}
	}
}

private struct MultipartFraming {
	let boundary: String
	let textParts: [MultipartForm.TextPart]
	let fileFieldName: String
	let filename: String

	var preamble: Data {
		var data = Data()
		for part in textParts {
			data.append("--\(boundary)\r\n")
			data.append("Content-Disposition: form-data; name=\"\(part.name)\"\r\n\r\n")
			data.append("\(part.value)\r\n")
		}
		data.append("--\(boundary)\r\n")
		data.append("Content-Disposition: form-data; name=\"\(fileFieldName)\"; filename=\"\(filename)\"\r\n\r\n")
		return data
	}

	var epilogue: Data {
		var data = Data()
		data.append("\r\n")
		data.append("--\(boundary)--\r\n")
		return data
	}
}

private extension Data {
	mutating func append(_ string: String) {
		append(Data(string.utf8))
	}
}

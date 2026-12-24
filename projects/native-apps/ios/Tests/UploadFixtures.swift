import Foundation

enum UploadFixtures {
	static let uploadId = "0123456789abcdef0123456789abcdef"
	static let selfPath = "/upload/\(uploadId)"
	static let confirmPath = "/upload/\(uploadId)/received"
	static let storageAddress = "https://storage.example.com/media"

	static let book = """
		{ "name": "book", "description": "Book: EPUB, DRM-free, up to 200 MB.", "accepts": { "application/epub+zip": [".epub"] }, "uploadCeilingBytes": 209715200, "ceilingLabel": "200 MB" }
		"""
	static let audio = """
		{ "name": "audio", "description": "Audio: MP3 or M4A, up to 256 MB.", "accepts": { "audio/mpeg": [".mp3"], "audio/mp4": [".m4a"] }, "uploadCeilingBytes": 268435456, "ceilingLabel": "256 MB" }
		"""
	static let video = """
		{ "name": "video", "description": "Video: MP4, up to 2 GB.", "accepts": { "video/mp4": [".mp4"] }, "uploadCeilingBytes": 2147483648, "ceilingLabel": "2 GB" }
		"""
	static let allowance = """
		, "transcriptAllowance": "20 minutes left today", "transcriptAllowanceSeconds": 1250
		"""

	static func collection(offersUploads: Bool = true) -> String {
		Fixtures.collection(entitiesJSON: [], extraLinks: offersUploads ? ", { \"rel\": [\"upload\"], \"href\": \"/upload\" }" : "")
	}

	static func entry(kinds: [String] = [book, audio, video], allowance: String = allowance) -> String {
		"""
		{ "class": ["upload"], "properties": { "kinds": [\(kinds.joined(separator: ", "))]\(allowance) }, "links": [{ "rel": ["self"], "href": "/upload" }],
		"actions": [{ "name": "stage-upload", "href": "/upload", "method": "POST", "type": "application/x-www-form-urlencoded",
		"fields": [{ "name": "fileName", "type": "text" }, { "name": "byteLength", "type": "number" }] }] }
		"""
	}

	static func staged(
		method: String = "POST",
		type: String = "multipart/form-data",
		fields: String = """
			{ "name": "success_action_status", "type": "hidden", "value": "201" }, { "name": "key", "type": "hidden", "value": "pending/one" },
			{ "name": "Policy", "type": "hidden", "value": "signed" }, { "name": "file", "type": "file" }
			"""
	) -> String {
		"""
		{ "class": ["upload-staged"], "links": [{ "rel": ["self"], "href": "\(selfPath)" }],
		"actions": [{ "name": "upload-content", "href": "\(storageAddress)", "method": "\(method)", "type": "\(type)", "fields": [\(fields)] },
		{ "name": "confirm-received", "href": "\(confirmPath)", "method": "POST" }] }
		"""
	}

	static let awaitingConfirm = """
		{ "class": ["upload-staged"], "links": [{ "rel": ["self"], "href": "\(selfPath)" }],
		"actions": [{ "name": "confirm-received", "href": "\(confirmPath)", "method": "POST" }] }
		"""

	static func refusal(code: String, message: String) -> String {
		"""
		{ "class": ["error"], "properties": { "code": "\(code)", "message": "\(message)",
		"messages": [{ "type": "error", "content": { "type": "text/html", "body": "\(message)" } }] } }
		"""
	}
}

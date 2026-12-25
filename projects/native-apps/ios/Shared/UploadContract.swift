import Foundation

struct UploadKind: Decodable, Equatable {
	let name: String
	let description: String
	let accepts: [String: [String]]
	let uploadCeilingBytes: Int
	let ceilingLabel: String
}

struct UploadEntry: Decodable {
	let kinds: [UploadKind]
	let transcriptAllowance: String?
	let transcriptAllowanceSeconds: Int?
	let stage: SirenAction

	private enum CodingKeys: String, CodingKey { case properties, actions }

	private enum PropertyKeys: String, CodingKey {
		case kinds, transcriptAllowance, transcriptAllowanceSeconds
	}

	init(from decoder: Decoder) throws {
		let entity = try decoder.container(keyedBy: CodingKeys.self)
		let properties = try entity.nestedContainer(keyedBy: PropertyKeys.self, forKey: .properties)
		kinds = try properties.decodeLossyArrayIfPresent(UploadKind.self, forKey: .kinds) ?? []
		transcriptAllowance = try properties.decodeLossyIfPresent(String.self, forKey: .transcriptAllowance)
		transcriptAllowanceSeconds = try properties.decodeLossyIfPresent(Int.self, forKey: .transcriptAllowanceSeconds)
		stage = try entity.requiredAction(named: "stage-upload", forKey: .actions)
	}
}

struct UploadConfirm: Codable, Equatable {
	let href: String
	let method: String
}

struct StorageForm: Equatable {
	let address: URL
	let hiddenFields: [MultipartForm.TextPart]
	let fileFieldName: String

	init?(action: SirenAction) {
		let fields = action.fields ?? []
		let files = fields.filter { $0.type == "file" }
		guard action.name == "upload-content",
			action.method.uppercased() == "POST",
			MediaType.matches(action.type, "multipart/form-data"),
			files.count == 1,
			let address = action.href.flatMap(URL.init(string:)), address.host != nil
		else { return nil }
		self.address = address
		hiddenFields = fields.filter { $0.type == "hidden" }.compactMap { field in
			field.value.map { MultipartForm.TextPart(name: field.name, value: $0) }
		}
		fileFieldName = files[0].name
	}
}

struct StagedUpload: Decodable, Equatable {
	let selfHref: String
	let confirm: UploadConfirm
	let storage: StorageForm?

	private enum CodingKeys: String, CodingKey { case links, actions }

	init(from decoder: Decoder) throws {
		let entity = try decoder.container(keyedBy: CodingKeys.self)
		let links = try entity.decode([SirenLink].self, forKey: .links)
		let confirm = try entity.requiredAction(named: "confirm-received", forKey: .actions)
		guard let selfHref = links.first(where: { $0.rel.contains("self") })?.href, let confirmHref = confirm.href else {
			throw DecodingError.dataCorruptedError(forKey: .links, in: entity, debugDescription: "a staged upload names itself and its confirm address")
		}
		self.selfHref = selfHref
		self.confirm = UploadConfirm(href: confirmHref, method: confirm.method)
		storage = try entity.decodeLossyArrayIfPresent(SirenAction.self, forKey: .actions)?.compactMap(StorageForm.init(action:)).first
	}
}

enum UploadSettlement: Equatable {
	case saved
	case staged(StagedUpload)
}

struct UploadRefusal: Error, Equatable {
	let status: Int
	let code: String?
	let messages: [ServerMessage]
	private let message: String?

	init(status: Int, body: Data) {
		let properties = (try? JSONDecoder().decode(SirenError.self, from: body))?.properties
		self.status = status
		code = properties?.code
		messages = properties?.messages ?? []
		message = properties?.message
	}

	var readerText: String? {
		let shown = messages.filter(\.isRenderable).map(\.plainText)
		return shown.isEmpty ? message : shown.joined(separator: "\n")
	}
}

private extension KeyedDecodingContainer {
	func requiredAction(named name: String, forKey key: Key) throws -> SirenAction {
		let actions = try decodeLossyArrayIfPresent(SirenAction.self, forKey: key)
		guard let action = actions?.first(where: { $0.name == name }) else {
			throw DecodingError.dataCorruptedError(forKey: key, in: self, debugDescription: "no \(name) action")
		}
		return action
	}
}

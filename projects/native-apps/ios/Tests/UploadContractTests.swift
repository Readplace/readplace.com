import XCTest
@testable import Readplace

final class UploadContractTests: XCTestCase {
	private static let base = "https://readplace.com"

	override func tearDown() {
		StubURLProtocol.reset()
		super.tearDown()
	}

	private func api(store: TokenStore = TestSupport.loggedInStore()) -> ReadplaceAPI {
		ReadplaceAPI(
			baseURL: Self.base,
			store: store,
			nativeUserAgent: TestSupport.nativeUserAgent,
			sessionConfiguration: TestSupport.stubbedConfiguration()
		)
	}

	private func answer(_ stub: StubURLProtocol.Stub) {
		StubURLProtocol.setHandler { _, _ in stub }
	}

	private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
		try JSONDecoder().decode(type, from: Data(json.utf8))
	}

	private func refusal(of work: () async throws -> UploadSettlement) async -> UploadRefusal? {
		do {
			_ = try await work()
			return nil
		} catch {
			return error as? UploadRefusal
		}
	}

	private let confirm = UploadConfirm(href: UploadFixtures.confirmPath, method: "POST")

	func testFindsTheUntitledUploadLink() async throws {
		answer(.json(200, UploadFixtures.collection()))
		let offered = try await api().loadReadlist(path: "/queue")
		answer(.json(200, UploadFixtures.collection(offersUploads: false)))
		let withheld = try await api().loadReadlist(path: "/queue")

		XCTAssertEqual(offered.uploadHref, "/upload")
		XCTAssertNil(withheld.uploadHref)
	}

	func testDropsAKindItCannotReadAndKeepsTheRest() async throws {
		answer(.json(200, UploadFixtures.entry(kinds: [#"{ "name": "hologram" }"#, UploadFixtures.book])))

		let entry = try await api().loadUploadEntry(href: "/upload")

		XCTAssertEqual(entry.kinds, [
			UploadKind(
				name: "book", description: "Book: EPUB, DRM-free, up to 200 MB.",
				accepts: ["application/epub+zip": [".epub"]], uploadCeilingBytes: 209_715_200, ceilingLabel: "200 MB"
			),
		])
		XCTAssertEqual(entry.transcriptAllowance, "20 minutes left today")
		XCTAssertEqual(entry.transcriptAllowanceSeconds, 1250)
	}

	func testReadsAnEntryWithNoAllowance() throws {
		let entry = try decode(UploadEntry.self, UploadFixtures.entry(kinds: [UploadFixtures.book], allowance: ""))

		XCTAssertNil(entry.transcriptAllowance)
		XCTAssertNil(entry.transcriptAllowanceSeconds)
		XCTAssertEqual(entry.stage.href, "/upload")
	}

	func testAnEntryThatCannotStageIsNotAnEntry() async {
		answer(.json(200, #"{ "properties": { }, "actions": [] }"#))

		do {
			_ = try await api().loadUploadEntry(href: "/upload")
			XCTFail("an entry with no way to stage has nothing to offer")
		} catch {
			guard case APIError.decoding = error else { return XCTFail("got \(error)") }
		}
	}

	func testKeepsTheStorageFieldsInTheServersOrder() async throws {
		answer(.json(200, UploadFixtures.staged()))
		let entry = try decode(UploadEntry.self, UploadFixtures.entry())

		let staged = try await api().stageUpload(entry: entry, fileName: "C++ & tea.epub", byteLength: 42)

		XCTAssertEqual(staged.selfHref, UploadFixtures.selfPath)
		XCTAssertEqual(staged.confirm, confirm)
		XCTAssertEqual(staged.storage?.address.absoluteString, UploadFixtures.storageAddress)
		XCTAssertEqual(staged.storage?.fileFieldName, "file")
		XCTAssertEqual(staged.storage?.hiddenFields, [
			MultipartForm.TextPart(name: "success_action_status", value: "201"),
			MultipartForm.TextPart(name: "key", value: "pending/one"),
			MultipartForm.TextPart(name: "Policy", value: "signed"),
		])
		let sent = try XCTUnwrap(StubURLProtocol.records.first)
		XCTAssertEqual(sent.request.httpMethod, "POST")
		XCTAssertEqual(
			Set(String(decoding: sent.body, as: UTF8.self).split(separator: "&")),
			["fileName=C%2B%2B%20%26%20tea.epub", "byteLength=42"],
			"a plus sign left bare in a form body reads as a space"
		)
	}

	func testRejectsAPutUploadContentAction() async throws {
		try await assertStagingFails(answering: UploadFixtures.staged(method: "PUT"))
	}

	func testRejectsAStorageFormWithTwoFileFields() async throws {
		let twoFiles = #"{ "name": "file", "type": "file" }, { "name": "cover", "type": "file" }"#
		try await assertStagingFails(answering: UploadFixtures.staged(fields: twoFiles))
	}

	func testRejectsAStagedUploadThatDoesNotNameItself() async throws {
		let nameless = UploadFixtures.awaitingConfirm.replacingOccurrences(of: "self", with: "other")
		try await assertStagingFails(answering: nameless)
	}

	private func assertStagingFails(answering json: String) async throws {
		answer(.json(200, json))
		let entry = try decode(UploadEntry.self, UploadFixtures.entry())
		do {
			_ = try await api().stageUpload(entry: entry, fileName: "a.epub", byteLength: 1)
			XCTFail("a form the app cannot fill in must not count as staged")
		} catch {
			guard case APIError.decoding = error else { return XCTFail("got \(error)") }
		}
	}

	func testAConfirm303IsSavedAndTheQueueIsNeverRequested() async throws {
		answer(.unfollowedRedirect(to: "/queue"))

		let settlement = try await api().confirmUpload(confirm)

		XCTAssertEqual(settlement, .saved)
		XCTAssertEqual(StubURLProtocol.records.map(\.request.url?.path), [UploadFixtures.confirmPath])
		let sent = try XCTUnwrap(StubURLProtocol.records.first)
		XCTAssertEqual(sent.request.httpMethod, "POST")
		XCTAssertEqual(sent.request.timeoutInterval, 45)
		XCTAssertEqual(sent.body, Data())
	}

	func testAskingAboutAStagedUploadNeedsNoStorageForm() async throws {
		answer(.json(200, UploadFixtures.awaitingConfirm))

		let settlement = try await api().askAboutUpload(selfHref: UploadFixtures.selfPath)

		XCTAssertEqual(settlement, .staged(try decode(StagedUpload.self, UploadFixtures.awaitingConfirm)))
		XCTAssertEqual(StubURLProtocol.records.map(\.request.httpMethod), ["GET"])
	}

	func testARefusalKeepsItsStatusCodeAndText() async {
		answer(.json(409, UploadFixtures.refusal(code: "upload_not_received", message: "Nothing arrived.")))
		let missing = await refusal { try await api().confirmUpload(confirm) }
		XCTAssertEqual(missing?.status, 409)
		XCTAssertEqual(missing?.code, "upload_not_received")
		XCTAssertEqual(missing?.readerText, "Nothing arrived.")

		answer(.json(422, Fixtures.sirenError(code: "book-quota", message: "Nine books today.")))
		let quota = await refusal { try await api().confirmUpload(confirm) }
		XCTAssertEqual(quota?.status, 422)
		XCTAssertEqual(quota?.code, "book-quota")
		XCTAssertEqual(quota?.readerText, "Nine books today.", "with no messages, the plain message speaks")

		answer(.json(403, Fixtures.messageRefusal([
			(type: "warning", mediaType: "text/html", body: "Your account is locked."),
			(type: "warning", mediaType: "application/x-future", body: "??"),
			(type: "warning", mediaType: "text/html", body: "Email us."),
		])))
		let locked = await refusal { try await api().askAboutUpload(selfHref: UploadFixtures.selfPath) }
		XCTAssertEqual(locked?.status, 403)
		XCTAssertNil(locked?.code)
		XCTAssertEqual(locked?.readerText, "Your account is locked.\nEmail us.")

		answer(StubURLProtocol.Stub(status: 429, headers: ["Content-Type": "application/json"], body: Data(#"{"message":"Too Many Requests"}"#.utf8)))
		let throttled = await refusal { try await api().confirmUpload(confirm) }
		XCTAssertEqual(throttled?.status, 429)
		XCTAssertNil(throttled?.code)
		XCTAssertNil(throttled?.readerText)
	}

	func testAConfirmRefreshesOnceOn401() async throws {
		StubURLProtocol.setHandler { request, _ in
			if request.url?.path == "/oauth/token" { return .json(200, Fixtures.tokenResponse(access: "access-2", refresh: "refresh-2")) }
			return request.value(forHTTPHeaderField: "Authorization") == "Bearer access-2" ? .unfollowedRedirect(to: "/queue") : .json(401, "{}")
		}

		let settlement = try await api().confirmUpload(confirm)

		XCTAssertEqual(settlement, .saved)
		XCTAssertEqual(StubURLProtocol.records(path: UploadFixtures.confirmPath).count, 2)
		XCTAssertEqual(StubURLProtocol.records(path: "/queue").count, 0, "the retry must not follow the redirect either")
	}

	func testATokenStillRefusedAfterTheRefreshIsUnauthorized() async {
		StubURLProtocol.setHandler { request, _ in
			request.url?.path == "/oauth/token" ? .json(200, Fixtures.tokenResponse(access: "access-2", refresh: "refresh-2")) : .json(401, "{}")
		}

		do {
			_ = try await api().confirmUpload(confirm)
			XCTFail("a refused token cannot confirm")
		} catch {
			guard case APIError.unauthorized = error else { return XCTFail("got \(error)") }
		}
	}
}

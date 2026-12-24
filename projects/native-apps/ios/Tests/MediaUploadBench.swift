import Foundation
import XCTest
@testable import Readplace

final class ScriptedUploadServer {
	enum Step: String {
		case discover = "GET /"
		case entry = "GET /upload"
		case stage = "POST /upload"
		case storage = "POST /media"
		case confirm = "POST /upload/0123456789abcdef0123456789abcdef/received"
		case ask = "GET /upload/0123456789abcdef0123456789abcdef"
		case refresh = "POST /oauth/token"
	}

	static let saved = StubURLProtocol.Stub.unfollowedRedirect(to: "/queue")
	static let throttled = StubURLProtocol.Stub(status: 429, headers: ["Content-Type": "application/json"], body: Data("{}".utf8))

	private let lock = NSLock()
	private var scripts: [Step: [() throws -> StubURLProtocol.Stub]] = [
		.discover: [{ .json(200, UploadFixtures.collection()) }],
		.entry: [{ .json(200, UploadFixtures.entry()) }],
		.stage: [{ .json(201, UploadFixtures.staged()) }],
		.storage: [{ StubURLProtocol.Stub(status: 201) }],
		.confirm: [{ ScriptedUploadServer.saved }],
		.ask: [{ .json(200, UploadFixtures.awaitingConfirm) }],
	]

	func answer(_ step: Step, _ answers: StubURLProtocol.Stub...) {
		script(step, answers.map { answer in { answer } })
	}

	func fail(_ step: Step, _ code: URLError.Code) {
		script(step, [{ throw URLError(code) }])
	}

	func start() {
		StubURLProtocol.setHandler { [self] request, _ in
			let step = try XCTUnwrap(Self.step(of: request), "\(request.httpMethod ?? "") \(request.url?.path ?? "")")
			return try next(step)()
		}
	}

	var steps: [Step] {
		StubURLProtocol.records.compactMap { Self.step(of: $0.request) }
	}

	func records(_ step: Step) -> [StubURLProtocol.Record] {
		StubURLProtocol.records.filter { Self.step(of: $0.request) == step }
	}

	private func script(_ step: Step, _ answers: [() throws -> StubURLProtocol.Stub]) {
		lock.lock(); defer { lock.unlock() }
		scripts[step] = answers
	}

	private func next(_ step: Step) throws -> () throws -> StubURLProtocol.Stub {
		lock.lock(); defer { lock.unlock() }
		var answers = try XCTUnwrap(scripts[step], step.rawValue)
		let answer = answers.removeFirst()
		if !answers.isEmpty { scripts[step] = answers }
		return answer
	}

	private static func step(of request: URLRequest) -> Step? {
		let path = request.url.map { $0.path.isEmpty ? "/" : $0.path } ?? ""
		return Step(rawValue: "\(request.httpMethod ?? "GET") \(path)")
	}
}

@MainActor
final class MediaUploadBench {
	let container = AppGroupContainer(url: TestSupport.temporaryContainer())
	let server = ScriptedUploadServer()
	let sessions = StubbedSessions()
	let sleeper = SleepRecorder()
	let looks = SleepRecorder()
	let tokenDefaults = TestSupport.ephemeralDefaults()
	private(set) lazy var tokens: TokenStore = {
		let store = TokenStore(defaults: tokenDefaults)
		store.save(OAuthTokens(accessToken: AccessToken(raw: "access-1"), refreshToken: RefreshToken(raw: "refresh-1")))
		return store
	}()
	var clock = Date(timeIntervalSinceReferenceDate: 800_000_000)
	var length: TimeInterval?
	var writeBody: MediaUploadSteps.WriteBody = MediaUploadParts.writeBody

	private(set) lazy var store = MediaUploadJobStore(container: container)
	private(set) lazy var unseenSave = UnseenSave(containerURL: container.url)
	private(set) lazy var api = ReadplaceAPI(
		baseURL: "https://readplace.com",
		store: tokens,
		nativeUserAgent: TestSupport.nativeUserAgent,
		sessionConfiguration: TestSupport.stubbedConfiguration()
	)
	private(set) lazy var oauth = OAuthService(
		endpoints: ServerEndpoints(origin: URL(string: "https://readplace.com")!),
		store: tokens,
		nativeUserAgent: TestSupport.nativeUserAgent,
		sessionConfiguration: TestSupport.stubbedConfiguration()
	)
	private(set) lazy var transfer = MediaUploadTransfer(
		store: store, appGroupId: "group.com.readplace", sleep: sleeper.sleep, makeSession: sessions.make
	)
	private(set) lazy var steps = makeSteps()

	init() {
		StubURLProtocol.reset()
		server.start()
	}

	func makeSteps() -> MediaUploadSteps {
		MediaUploadSteps(
			store: store,
			transfer: transfer,
			api: api,
			oauth: oauth,
			unseenSave: unseenSave,
			now: { self.clock },
			sleep: sleeper.sleep,
			readLength: { _ in self.length },
			writeBody: { form, url in try await self.writeBody(form, url) }
		)
	}

	func makeResume() -> ResumeMediaUploads {
		makeResume(backgroundTime: FakeBackgroundTime())
	}

	func makeResume(backgroundTime: FakeBackgroundTime) -> ResumeMediaUploads {
		ResumeMediaUploads(
			parts: MediaUploadParts(store: store, transfer: transfer, steps: steps),
			oauth: oauth,
			now: { self.clock },
			sleep: looks.sleep,
			makeBackgroundTime: { backgroundTime }
		)
	}

	func job(
		_ fileName: String = "Middlemarch.epub",
		bytes: Int = 64,
		epoch: String = "",
		_ change: (inout MediaUploadJob) -> Void = { $0.move(to: .copied) }
	) throws -> MediaUploadClaim {
		let claim = try store.create(accountEpoch: epoch, fileName: fileName, byteLength: bytes, now: clock)
		let job = try XCTUnwrap(store.load(claim.id))
		try Data("source".utf8).write(to: store.sourceURL(of: job.id, fileName: job.fileName))
		try store.update(claim, now: clock, change)
		return claim
	}

	func stagedJob(_ state: MediaUploadState, _ change: (inout MediaUploadJob) -> Void = { _ in }) throws -> MediaUploadClaim {
		let staged = try JSONDecoder().decode(StagedUpload.self, from: Data(UploadFixtures.staged().utf8))
		let claim = try job { $0.move(to: .copied) }
		let body = store.newBodyURL(for: claim)
		try Data("body".utf8).write(to: body)
		try store.update(claim, now: clock) { job in
			job.selfHref = staged.selfHref
			job.confirm = staged.confirm
			job.storageHref = URL(string: UploadFixtures.storageAddress)
			job.stagedAt = clock
			job.bodyName = body.lastPathComponent
			job.contentType = "multipart/form-data; boundary=b"
			job.attempt = 1
			job.move(to: state)
			change(&job)
		}
		return claim
	}

	func run(_ claim: MediaUploadClaim, maySend: Bool = true) async -> MediaUploadEnding {
		await steps.run(claim, maySend: maySend) { _, _ in }
	}

	func claimAgain(_ claim: MediaUploadClaim) throws -> MediaUploadClaim {
		try XCTUnwrap(store.claim(claim.id, now: clock), "the job is still held")
	}

	func failure(of claim: MediaUploadClaim) -> MediaUploadFailure? {
		store.load(claim.id)?.failure
	}

	func fileNames(of claim: MediaUploadClaim) -> [String] {
		let folder = container.url.appendingPathComponent("Library/Application Support/media-uploads")
		let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
		return names.filter { $0.hasPrefix(claim.id.raw) }.map { String($0.dropFirst(claim.id.raw.count + 1)) }.sorted()
	}
}

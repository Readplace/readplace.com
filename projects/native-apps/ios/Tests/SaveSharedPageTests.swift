import XCTest
@testable import Readplace

/// End-to-end coverage of the share-save journey: `SaveSharedPage.run` drives the
/// real list → save → readlist decision tree through the production API, token and
/// upload-queue types, with the page capture faked by `FakeHTMLCaptor` and the
/// network by `StubURLProtocol`.
@MainActor
final class SaveSharedPageTests: XCTestCase {
	nonisolated override func setUp() {
		super.setUp()
		StubURLProtocol.reset()
	}

	private func makeAPI(store: TokenStore) -> ReadplaceAPI {
		ReadplaceAPI(baseURL: AppConfig.serverBaseURL, store: store, nativeUserAgent: TestSupport.nativeUserAgent, sessionConfiguration: TestSupport.stubbedConfiguration())
	}

	/// Every save shares the same shape: the readlist, and a URL-only save that
	/// answers 201. Anything else — including a content upload, which this journey
	/// never makes — lands in the 404 arm and fails loudly.
	private func serveReadlistAndSave(messagesJSON: String? = nil, extra: @escaping (URLRequest) -> StubURLProtocol.Stub? = { _ in nil }) {
		StubURLProtocol.setHandler { request, _ in
			if let stub = extra(request) { return stub }
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return request.httpMethod == "POST"
					? .json(201, Fixtures.article(id: "url-saved"))
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], messagesJSON: messagesJSON))
			default:
				return .json(404, "{}")
			}
		}
	}

	private func makeSaver(
		store: TokenStore,
		captor: HTMLCapturing,
		container: URL,
		stillSavingAfter: TimeInterval = 4,
		shareTarget: ShareTarget? = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer())),
		readlistChooser: ReadlistChoosing = FakeReadlistChooser { [$0[0]] }
	) -> SaveSharedPage {
		SaveSharedPage(
			store: store,
			api: makeAPI(store: store),
			captor: captor,
			jobs: UploadJobStore(containerURL: container),
			unseenSave: UnseenSave(containerURL: container),
			shareTarget: shareTarget,
			readlistChooser: readlistChooser,
			stillSavingAfter: stillSavingAfter
		)
	}

	private nonisolated func urlOnlyPosts() -> [StubURLProtocol.Record] {
		StubURLProtocol.records(path: "/queue").filter { $0.request.httpMethod == "POST" }
	}

	private nonisolated func queuedJobs(in container: URL) -> [UploadJob] {
		UploadJobStore(containerURL: container).loadAll(now: .distantFuture)
	}

	private nonisolated func assertUploadedNothing(file: StaticString = #filePath, line: UInt = #line) {
		let uploads = StubURLProtocol.records.filter {
			$0.request.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/") == true
		}
		XCTAssertEqual(
			uploads.count, 0,
			"the extension stages content locally; the app is what uploads it",
			file: file,
			line: line
		)
	}

	private func stagedParts(of job: UploadJob, in container: URL) throws -> [MultipartPart] {
		guard case .ready(let contentType) = job.state else {
			XCTFail("expected a ready job, got \(job.state)")
			return []
		}
		return TestSupport.multipartParts(
			contentType: contentType,
			body: try Data(contentsOf: UploadJobStore(containerURL: container).bytesURL(for: job))
		)
	}

	func testSavesTheLinkFirstThenLeavesTheCaptureReadyForTheApp() async throws {
		let store = TestSupport.loggedInStore(access: "access-1")
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html><body>hi</body></html>", title: "Captured", mediaType: nil, mainFrameStatus: 200))
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		let saver = makeSaver(store: store, captor: captor, container: container)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(captor.capturedURLs, [URL(string: "https://example.com/post")!])

		let saveRecords = urlOnlyPosts()
		XCTAssertEqual(saveRecords.count, 1, "the link is saved with one URL-only POST")
		let saved = try XCTUnwrap(saveRecords.first)
		XCTAssertEqual(TestSupport.jsonObject(saved.body)["url"] as? String, "https://example.com/post")
		XCTAssertEqual(
			saved.request.value(forHTTPHeaderField: "X-Readplace-Client"), "ios",
			"the share-extension save must carry the iOS client header so the server records onboarding step 2"
		)
		assertUploadedNothing()

		let job = try XCTUnwrap(queuedJobs(in: container).first)
		XCTAssertEqual(queuedJobs(in: container).count, 1)
		XCTAssertEqual(job.url, "https://example.com/post", "the app keys the upload on the link the reader saved")
		let parts = try stagedParts(of: job, in: container)
		XCTAssertEqual(parts.first { $0.name == "url" }?.text, "https://example.com/post")
		XCTAssertEqual(parts.first { $0.name == "mediaType" }?.text, "text/html")
		XCTAssertEqual(parts.first { $0.name == "title" }?.text, "Captured")
		let contentPart = try XCTUnwrap(parts.first { $0.name == "content" })
		XCTAssertEqual(contentPart.filename, "content", "the content part needs a filename so the server treats it as a file")
		XCTAssertEqual(contentPart.text, "<html><body>hi</body></html>")
	}

	func testReadlistsTheJobBeforeItReportsTheLinkSaved() async throws {
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200), delay: 0.2)
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		var statesWhenReported: [UploadJob.State] = []
		let saver = makeSaver(store: store, captor: captor, container: container)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { _ in statesWhenReported = self.queuedJobs(in: container).map(\.state) }
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(
			statesWhenReported, [.capturePending(detectedMediaType: nil)],
			"the job is on disk, and still owed a capture, at the moment the sheet is told the link is saved"
		)
		assertUploadedNothing()
	}

	func testRecordsTheSaveForTheAppBeforeItReportsTheLinkSaved() async throws {
		// The app decides on return whether a deep-scrolled list is worth resetting
		// by this marker, so it must be on disk by the moment the sheet may close —
		// which is the moment the save is reported.
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		var recordedWhenReported = false
		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: container
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { _ in recordedWhenReported = UnseenSave(containerURL: container).exists }
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertTrue(
			recordedWhenReported,
			"the marker is on disk at the moment the sheet is told the link is saved, so leaving right away still refreshes the app"
		)
	}

	func testMarksTheJobReadyOnceTheCaptureIsStaged() async throws {
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200))
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		let saver = makeSaver(store: store, captor: captor, container: container)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		let job = try XCTUnwrap(queuedJobs(in: container).first)
		XCTAssertEqual(try stagedParts(of: job, in: container).first { $0.name == "content" }?.text, "<html>hi</html>")
		assertUploadedNothing()
	}

	func testReportsTheLinkSavedBeforeTheContentIsStaged() async throws {
		// The sheet is told "Saved" the moment the link lands, with the capture
		// still running behind it.
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200), delay: 0.2)
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		var savePostsWhenReported = -1
		var readyWhenReported = true
		let saver = makeSaver(store: store, captor: captor, container: container)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { _ in
				savePostsWhenReported = self.urlOnlyPosts().count
				readyWhenReported = self.queuedJobs(in: container).contains { $0.state == .ready(contentType: "text/html") }
			}
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(savePostsWhenReported, 1, "the link is already on the server when the sheet is told 'Saved'")
		XCTAssertFalse(readyWhenReported, "the sheet does not wait for the capture before saying 'Saved'")
		let job = try XCTUnwrap(queuedJobs(in: container).first)
		XCTAssertEqual(try stagedParts(of: job, in: container).first { $0.name == "content" }?.text, "<html>hi</html>")
		assertUploadedNothing()
	}

	func testWaitsForACaptureThatOutlastsTheStillSavingThreshold() async throws {
		// The render ran past the point the sheet starts saying so. The journey
		// keeps waiting — the captor's own timeout is the only bound — so the
		// content is staged rather than abandoned.
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>slow</html>", title: "Slow", mediaType: nil, mainFrameStatus: 200), delay: 0.3)
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		let saver = makeSaver(store: store, captor: captor, container: container, stillSavingAfter: 0.05)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		let job = try XCTUnwrap(queuedJobs(in: container).first)
		XCTAssertEqual(try stagedParts(of: job, in: container).first { $0.name == "content" }?.text, "<html>slow</html>")
		XCTAssertEqual(urlOnlyPosts().count, 1, "the link was saved exactly once, with no retry of any kind")
		assertUploadedNothing()
	}

	func testSignalsStillSavingWhenTheJourneyOutlastsItsThreshold() async throws {
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>slow</html>", title: "Slow", mediaType: nil, mainFrameStatus: 200), delay: 0.3)
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		var stillSaving = 0
		let saver = makeSaver(store: store, captor: captor, container: container, stillSavingAfter: 0.05)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onStillSaving: { stillSaving += 1 }
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(stillSaving, 1, "the reader is told the sheet is still working, once")
		assertUploadedNothing()
	}

	func testSaysNothingAboutStillSavingWhenTheJourneySettlesFirst() async throws {
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200))
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		var stillSaving = 0
		let saver = makeSaver(store: store, captor: captor, container: container, stillSavingAfter: 30)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onStillSaving: { stillSaving += 1 }
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(stillSaving, 0, "a save that settles inside the threshold never says it is running long")
		assertUploadedNothing()
	}

	func testSpeaksTheServersConfirmationFromTheSaveResponse() async throws {
		// The 201 carries what to tell the reader; the journey hands it to the
		// sheet at the moment it paints, and the outcome carries the same words —
		// so the copy changes server-side, with no App Store release.
		let store = TestSupport.loggedInStore()
		let emptyCaptor = FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil))
		let savedBody = """
		{
			"class": ["article"],
			"properties": {
				"id": "url-saved",
				"url": "https://example.com/post",
				"status": "unread",
				"savedAt": "2026-05-30T10:00:00.000Z",
				"messages": [
					{ "type": "success", "content": { "type": "text/html", "body": "Article saved" } },
					{ "type": "success", "content": { "type": "text/html", "body": "Saved to your reading list" } },
					{ "type": "success", "content": { "type": "application/pdf", "body": "%PDF-" } }
				]
			}
		}
		"""
		serveReadlistAndSave(extra: { request in
			guard request.url?.path == "/queue", request.httpMethod == "POST" else { return nil }
			return .json(201, savedBody)
		})

		var reported: [ServerMessage] = []
		let saver = makeSaver(store: store, captor: emptyCaptor, container: TestSupport.temporaryContainer())
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(reported.map(\.plainText), ["Article saved", "Saved to your reading list"],
			"the sheet is handed the renderable confirmation, and only the renderable")
		XCTAssertEqual(outcome, .savedAwaitingUpload(reported))
		assertUploadedNothing()
	}

	func testStagesTheSharedPdfBytesWithoutRenderingOrRefetching() async throws {
		// The share sheet delivered the PDF itself (Safari's PDF viewer, Files).
		// The journey must stage those bytes directly — no WKWebView render, no
		// refetch of an origin that might block a cookie-less second request.
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>never used</html>", title: "never used", mediaType: nil, mainFrameStatus: 200))
		let container = TestSupport.temporaryContainer()
		let pdfBytes = Data("%PDF-1.7\nshared pdf body".utf8)
		serveReadlistAndSave()

		let saver = makeSaver(store: store, captor: captor, container: container)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/paper.pdf")!,
			fallbackTitle: "Paper",
			sharedPdf: { pdfBytes }
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(captor.capturedURLs, [], "delivered bytes must not trigger a WKWebView render")
		XCTAssertTrue(
			StubURLProtocol.records(path: "/paper.pdf").isEmpty,
			"delivered bytes must not be refetched from the origin"
		)

		let job = try XCTUnwrap(queuedJobs(in: container).first)
		let parts = try stagedParts(of: job, in: container)
		XCTAssertEqual(parts.first { $0.name == "url" }?.text, "https://example.com/paper.pdf")
		XCTAssertEqual(parts.first { $0.name == "mediaType" }?.text, "application/pdf")
		XCTAssertEqual(parts.first { $0.name == "title" }?.text, "Paper")
		XCTAssertEqual(parts.first { $0.name == "content" }?.body, pdfBytes, "the shared PDF bytes must reach the app unaltered")
		assertUploadedNothing()
	}

	func testLeavesThePdfTheCaptorOnlyDetectedForTheAppToFetch() async throws {
		// A shared URL the captor resolved to a PDF: the extension has no bytes to
		// stage, so it hands the app the media type and lets the app — which is not
		// running under the share sheet's memory budget — fetch them.
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: "application/pdf", mainFrameStatus: 200))
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		let saver = makeSaver(store: store, captor: captor, container: container)
		let outcome = await saver.run(url: URL(string: "https://example.com/paper.pdf")!, fallbackTitle: "Paper", sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(
			queuedJobs(in: container).map(\.state), [.capturePending(detectedMediaType: "application/pdf")],
			"the app is told what the captor learned, so it does not have to re-detect it"
		)
		XCTAssertTrue(
			StubURLProtocol.records(path: "/paper.pdf").isEmpty,
			"the extension must not spend its memory budget fetching the PDF"
		)
		assertUploadedNothing()
	}

	func testIgnoresSharedBytesWithoutPdfMagic() async throws {
		// Bytes the share sheet claimed were a PDF but that don't carry the `%PDF-`
		// magic header must not be staged; the journey falls back to the normal
		// capture path for the URL.
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html><body>hi</body></html>", title: "Captured", mediaType: nil, mainFrameStatus: 200))
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		let saver = makeSaver(store: store, captor: captor, container: container)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: { Data("not a pdf at all".utf8) }
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(
			captor.capturedURLs, [URL(string: "https://example.com/post")!],
			"junk shared bytes must fall back to the capture path"
		)
		let job = try XCTUnwrap(queuedJobs(in: container).first)
		XCTAssertEqual(
			try stagedParts(of: job, in: container).first { $0.name == "mediaType" }?.text, "text/html",
			"the junk bytes must never be staged as a PDF"
		)
		assertUploadedNothing()
	}

	func testLeavesTheJobPendingWhenTheCaptureIsEmpty() async throws {
		// The capture produced no HTML, so there is nothing to stage — the job
		// stays as it was admitted, for the app to capture on device.
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: "Shared title", sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(urlOnlyPosts().count, 1)
		XCTAssertEqual(queuedJobs(in: container).map(\.state), [.capturePending(detectedMediaType: nil)])
		assertUploadedNothing()
	}

	func testUploadsNothingWhenTheSharedPageAnsweredTheDeviceWithANon2xx() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>captcha</html>", title: "Just a moment", mediaType: "text/html", mainFrameStatus: 403)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: "Shared title", sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(urlOnlyPosts().count, 1, "the link itself is still saved")
		XCTAssertEqual(
			queuedJobs(in: container).map(\.state), [.capturePending(detectedMediaType: nil)],
			"an error page the origin answered with is never staged as the article"
		)
		assertUploadedNothing()
	}

	func testSharesAServedPageAsATap() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		serveReadlistAndSave()

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: "text/html", mainFrameStatus: 200)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		let job = try XCTUnwrap(queuedJobs(in: container).first)
		XCTAssertEqual(try stagedParts(of: job, in: container).first { $0.name == "captureTrigger" }?.text, "manual")
	}

	func testReadlistsNothingWhenTheServerAdvertisesNoContentAction() async throws {
		// The server offers the URL-only save but no `save-content`. There is
		// nowhere to send the capture, so nothing is queued for the app.
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		let saveArticleOnly = """
		{ "name": "save-article", "href": "/queue", "method": "POST", "type": "application/json", "fields": [{ "name": "url", "type": "url" }] }
		"""
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return request.httpMethod == "POST"
					? .json(201, Fixtures.article(id: "url-saved"))
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], actionsJSON: saveArticleOnly))
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .saved([]))
		XCTAssertEqual(queuedJobs(in: container), [])
		assertUploadedNothing()
	}

	func testReadlistsNothingWithoutASharedContainer() async throws {
		// A build whose App Group container cannot be resolved still saves the link;
		// only the enrichment upload is lost.
		let store = TestSupport.loggedInStore()
		serveReadlistAndSave()

		let saver = SaveSharedPage(
			store: store,
			api: makeAPI(store: store),
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			jobs: nil,
			unseenSave: nil,
			shareTarget: ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer())),
			readlistChooser: FakeReadlistChooser { [$0[0]] }
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .saved([]))
		XCTAssertEqual(urlOnlyPosts().count, 1)
		assertUploadedNothing()
	}

	func testRefusesWhenTheServerRefusesTheSave() async throws {
		// The server refuses the save with a message-only error (e.g. a locked
		// account). The journey must surface it as `.refused` so the shell shows the
		// server's message, and must readlist nothing for an article that never landed.
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return request.httpMethod == "POST"
					? .json(403, Fixtures.accountLockedError())
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		guard case let .refused(messages) = outcome else {
			return XCTFail("expected .refused, got \(outcome)")
		}
		XCTAssertEqual(messages.first?.content.type, "text/html")
		XCTAssertTrue(
			messages.first?.content.body.contains("readplace+verification@readplace.com") ?? false,
			"the refusal must carry the server's contact message verbatim"
		)
		XCTAssertEqual(queuedJobs(in: container), [], "a refused save has no article to enrich")
		XCTAssertFalse(
			UnseenSave(containerURL: container).exists,
			"a refused save must not make the app reset a deep-scrolled list for a link that never landed"
		)
		XCTAssertEqual(
			urlOnlyPosts().count, 1,
			"a refusal is the server's answer, not a stale address: the save is not re-discovered and retried"
		)
		assertUploadedNothing()
	}

	func testRefusesWithoutRetryingWhenTheServerRefusesInAMediaTypeItCannotRender() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return request.httpMethod == "POST"
					? .json(403, Fixtures.messageRefusal([(type: "warning", mediaType: "text/markdown", body: "**locked**")]))
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(
			outcome, .refused([]),
			"the message is dropped for its media type, but the refusal still stands rather than degrading to a generic failure"
		)
		XCTAssertEqual(urlOnlyPosts().count, 1, "a refusal is never re-discovered and retried")
		XCTAssertEqual(queuedJobs(in: container), [], "a refused save has no article to enrich")
		XCTAssertFalse(UnseenSave(containerURL: container).exists, "no link landed, so the app owes the list no reset")
		assertUploadedNothing()
	}

	private static func saveArticleActionJSON(href: String) -> String {
		"""
		{ "name": "save-article", "title": "Save a link", "href": "\(href)", "method": "POST", "type": "application/json", "fields": [{ "name": "url", "type": "url" }, { "name": "readlists", "type": "text", "maxItems": 7 }] }
		"""
	}

	private nonisolated func discoveryReads() -> [StubURLProtocol.Record] {
		StubURLProtocol.records.filter { $0.request.httpMethod == "GET" }
	}

	private static func pathAndQuery(_ url: URL?) -> String {
		guard let url else { return "" }
		return url.query.map { "\(url.path)?\($0)" } ?? url.path
	}

	private func readPaths() -> [String] {
		discoveryReads().map { Self.pathAndQuery($0.request.url) }
	}

	private func savePaths() -> [String] {
		StubURLProtocol.records
			.filter { $0.request.httpMethod == "POST" }
			.map { Self.pathAndQuery($0.request.url) }
	}

	func testReDiscoversPastTheCacheAndRetriesOnceWhenTheSaveActionHasMoved() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		var queueGETs = 0
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				queueGETs += 1
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1")],
					actionsJSON: Self.saveArticleActionJSON(href: queueGETs == 1 ? "/queue/save-v1" : "/queue/save-v2")
				))
			case "/queue/save-v1":
				return .json(410, "{}")
			case "/queue/save-v2":
				return .json(201, Fixtures.article(id: "url-saved"))
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .saved([]))
		XCTAssertEqual(
			StubURLProtocol.records.filter { $0.request.httpMethod == "POST" }.map { $0.request.url?.path },
			["/queue/save-v1", "/queue/save-v2"],
			"the save is retried exactly once, against the action the fresh discovery advertised"
		)
		let rediscovery = Array(discoveryReads().suffix(2))
		XCTAssertEqual(
			rediscovery.map { $0.request.url?.path }, ["/", "/queue"],
			"the re-discovery starts from the entry point, the one URL the client knows"
		)
		XCTAssertEqual(
			rediscovery.map { $0.request.cachePolicy }, [.reloadIgnoringLocalCacheData, .reloadIgnoringLocalCacheData],
			"and bypasses the discovery cache, so the moved href is never re-read from the stale copy"
		)
		XCTAssertTrue(UnseenSave(containerURL: container).exists, "the retried save landed, so the app owes the list a refresh")
	}

	func testOneObservationSurvivesSaveRediscoveryAndTheQueuedAttachment() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		let lookup = #"{"name":"lookup-article","href":"/lookup","method":"GET","fields":[{"name":"url","type":"url"},{"name":"preparePick","type":"text"}]}"#
		let upload = #"{"name":"save-content","href":"/upload","method":"POST"}"#
		let observed = #"{"name":"save-article","href":"/save","method":"POST","fields":[{"name":"pickGesture","type":"hidden","value":"original-observation"}]}"#
		var saves = 0
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				let actions = [Self.saveArticleActionJSON(href: "/save"), lookup, upload].joined(separator: ",")
				return .json(200, Fixtures.collection(entitiesJSON: [], actionsJSON: actions))
			case "/lookup":
				return .json(200, Fixtures.collection(entitiesJSON: [], actionsJSON: observed))
			case "/save":
				saves += 1
				return saves == 1 ? .json(410, "{}") : .json(201, Fixtures.article(id: "saved"))
			default:
				return .json(404, "{}")
			}
		}
		let saver = makeSaver(store: store, captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<p>saved</p>", title: nil, mediaType: nil, mainFrameStatus: 200)), container: container)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)
		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(StubURLProtocol.records(path: "/lookup").count, 1)
		XCTAssertEqual(saveBodies().compactMap { $0["pickGesture"] as? String }, ["original-observation", "original-observation"])
		XCTAssertEqual(queuedJobs(in: container).first?.pickGesture, "original-observation")
	}

	func testTheShareSheetReadsTheListThroughItsDiscoveryCache() async {
		serveReadlistAndSave()
		let saver = makeSaver(
			store: TestSupport.loggedInStore(),
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
			container: TestSupport.temporaryContainer()
		)

		_ = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(discoveryReads().map { $0.request.url?.path }, ["/", "/queue"])
		XCTAssertEqual(
			discoveryReads().map { $0.request.cachePolicy }, [.useProtocolCachePolicy, .useProtocolCachePolicy],
			"the share sheet keeps its cached discovery; only the app's list always asks the server"
		)
	}

	func testRetriesTheSaveOnlyOnce() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1")],
					actionsJSON: Self.saveArticleActionJSON(href: "/queue/save-v1")
				))
			case "/queue/save-v1":
				return .json(410, "{}")
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .failed("Server error 410."))
		XCTAssertEqual(
			StubURLProtocol.records.filter { $0.request.httpMethod == "POST" }.count, 2,
			"one re-discovery and one retry: a second failure surfaces instead of looping"
		)
		XCTAssertEqual(StubURLProtocol.records(path: "/queue").count, 2, "the collection was read twice — the discovery and the one re-discovery")
		XCTAssertFalse(UnseenSave(containerURL: container).exists, "nothing landed, so the app owes the list no reset")
	}

	func testDoesNotReDiscoverAfterAForbiddenSave() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return request.httpMethod == "POST"
					? .json(403, "{}")
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .failed("Server error 403."))
		XCTAssertEqual(urlOnlyPosts().count, 1, "a 403 is the server's answer, not a stale address: no re-discovery, no retry")
		XCTAssertEqual(StubURLProtocol.records(path: "/queue").filter { $0.request.httpMethod == "GET" }.count, 1)
	}

	func testSaysTheDailySaveLimitIsReachedWithoutReDiscoveringOrPostingAgain() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return request.httpMethod == "POST"
					? .json(429, Fixtures.sirenError(code: "daily_save_limit", message: "You've reached today's limit for new saves. Links you already saved still open."))
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")]))
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .dailySaveLimitReached("You've reached today's limit for new saves. Links you already saved still open."))
		XCTAssertEqual(urlOnlyPosts().count, 1, "the daily limit is the server's answer, not a stale address: no re-discovery, no second post")
		XCTAssertEqual(StubURLProtocol.records(path: "/queue").filter { $0.request.httpMethod == "GET" }.count, 1)
	}

	func testGivesUpWhenTheReDiscoveredCollectionOffersNoSaveAction() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		var queueGETs = 0
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				queueGETs += 1
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1")],
					actionsJSON: queueGETs == 1 ? Self.saveArticleActionJSON(href: "/queue/save-v1") : ""
				))
			case "/queue/save-v1":
				return .json(404, "{}")
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .noSaveAction, "the fresh discovery is the truth: with no save action advertised there is nothing left to retry")
		XCTAssertEqual(
			StubURLProtocol.records.filter { $0.request.httpMethod == "POST" }.map { $0.request.url?.path }, ["/queue/save-v1"],
			"only the first, stale-href save was attempted"
		)
	}

	func testGuardsWhenLoggedOut() async throws {
		// A logged-out store must short-circuit before any network call or PDF
		// byte load.
		let loggedOut = TokenStore(defaults: TestSupport.ephemeralDefaults())
		let container = TestSupport.temporaryContainer()
		let saver = makeSaver(
			store: loggedOut,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html></html>", title: "x", mediaType: nil, mainFrameStatus: 200)),
			container: container
		)

		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: { () async -> Data? in
			XCTFail("PDF bytes must not be loaded when logged out")
			return nil
		})

		XCTAssertEqual(outcome, .notLoggedIn)
		XCTAssertTrue(StubURLProtocol.records.isEmpty, "no network must be attempted when logged out")
		XCTAssertEqual(queuedJobs(in: container), [])
		assertUploadedNothing()
	}

	func testAPdfWithNoLinkAsksForItsLink() async throws {
		// A PDF shared with no web link (e.g. straight from the Files app) has no
		// URL to key the article on.
		let store = TestSupport.loggedInStore()
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html></html>", title: "x", mediaType: nil, mainFrameStatus: 200))
		let container = TestSupport.temporaryContainer()
		let saver = makeSaver(store: store, captor: captor, container: container)

		let outcome = await saver.run(url: nil, fallbackTitle: "Form.pdf", sharedPdf: { () async -> Data? in
			XCTFail("PDF bytes must not be loaded when there is no article URL")
			return nil
		})

		XCTAssertEqual(outcome, .pdfNeedsLink)
		XCTAssertEqual(captor.capturedURLs, [])
		XCTAssertTrue(StubURLProtocol.records.isEmpty, "no network must be attempted without an article URL")
		XCTAssertEqual(queuedJobs(in: container), [])
		assertUploadedNothing()
	}

	func testTextWithNoLinkStillReportsNoLink() async throws {
		let captor = FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html></html>", title: "x", mediaType: nil, mainFrameStatus: 200))
		let container = TestSupport.temporaryContainer()
		let saver = makeSaver(store: TestSupport.loggedInStore(), captor: captor, container: container)

		let outcome = await saver.run(url: nil, fallbackTitle: "a note", sharedPdf: nil)

		XCTAssertEqual(outcome, .noLink)
		XCTAssertEqual(captor.capturedURLs, [])
		XCTAssertTrue(StubURLProtocol.records.isEmpty)
	}

	func testReturnsNoSaveActionWhenServerOffersNoUrlOnlySave() async throws {
		// The readlist loaded but advertised no `save-article`, so there is no link to
		// save and nothing to enrich.
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		let searchOnly = """
		{ "name": "search", "href": "/queue", "method": "GET" }
		"""
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], actionsJSON: searchOnly))
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .noSaveAction)
		XCTAssertTrue(
			StubURLProtocol.records.filter { $0.request.httpMethod == "POST" }.isEmpty,
			"no save must be attempted when the server offers no save action"
		)
		XCTAssertEqual(queuedJobs(in: container), [])
		assertUploadedNothing()
	}

	func testFailsWhenReadlistResponseIsUndecodable() async throws {
		// The readlist replied 200 with the negotiated Siren media type but a body
		// that is not a Siren collection (a JSON array), so the journey surfaces
		// the API's own decode message as .failed — and attempts no save.
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return .json(200, "[]")
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .failed("Could not read the server response."))
		XCTAssertEqual(queuedJobs(in: container), [])
		assertUploadedNothing()
	}

	func testFailsWithAGenericMessageWhenTheTransportErrorDescribesNothing() async throws {
		// A transport failure the client cannot read a message out of still has to
		// say something the user can act on, rather than showing an empty card.
		struct WordlessTransportFailure: Error {}
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		StubURLProtocol.setHandler { _, _ in throw WordlessTransportFailure() }

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: container
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .failed("Save failed."))
		XCTAssertEqual(queuedJobs(in: container), [])
		assertUploadedNothing()
	}

	func testSurfacesTheServerSaveNoticeAsSoonAsTheListLoads() async throws {
		// The readlist collection carries the server's save notice. The journey must
		// hand it to the shell as soon as the list loads — before the save lands —
		// so the caption is on screen for the whole phase it describes.
		let store = TestSupport.loggedInStore()
		let notice = "{ \"type\": \"warning\", \"content\": { \"type\": \"text/html\", \"body\": \"Don't close this — it's still saving.\" } }"
		serveReadlistAndSave(messagesJSON: notice)

		var noticed: [ServerMessage] = []
		var savePostsWhenNoticed = -1
		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: TestSupport.temporaryContainer()
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onNotice: { messages in
				noticed = messages
				savePostsWhenNoticed = self.urlOnlyPosts().count
			}
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(
			noticed.map(\.plainText), ["Don't close this — it's still saving."],
			"the server's save notice reaches the shell verbatim"
		)
		XCTAssertEqual(savePostsWhenNoticed, 0, "the notice is up before the save it describes")
		assertUploadedNothing()
	}

	func testFiresTheNoticeCallbackEmptyWhenTheServerOffersNone() async throws {
		// A server that emits no collection notice still drives the callback once — with
		// no messages — so the shell can leave the caption hidden rather than assume it.
		let store = TestSupport.loggedInStore()
		serveReadlistAndSave()

		var callbackCount = 0
		var lastMessages: [ServerMessage] = []
		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: TestSupport.temporaryContainer()
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onNotice: { messages in
				callbackCount += 1
				lastMessages = messages
			}
		)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(callbackCount, 1, "the callback fires exactly once per save")
		XCTAssertTrue(lastMessages.isEmpty, "with no server notice, the callback carries no messages")
		assertUploadedNothing()
	}

	private static func readlistCollection(current: String) -> String {
		Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1")],
			actionsJSON: saveArticleActionJSON(href: "/queue"),
			readlistsJSON: ownReadlists(current: current)
		)
	}

	private static func ownReadlists(current href: String) -> String {
		func rel(_ entry: String) -> String { entry == href ? "current" : "readlist" }
		return """
		{ "label": "All", "rel": "\(rel("/queue"))", "href": "/queue" },
		{ "label": "Work", "rel": "\(rel("/queue?queue=work"))", "href": "/queue?queue=work" },
		{ "label": "Home", "rel": "\(rel("/queue?queue=home"))", "href": "/queue?queue=home" }
		"""
	}

	private static func savedArticle(confirmation: String) -> String {
		"""
		{
			"class": ["article"],
			"properties": {
				"id": "url-saved",
				"url": "https://example.com/post",
				"status": "unread",
				"savedAt": "2026-05-30T10:00:00.000Z",
				"messages": [
					{ "type": "success", "content": { "type": "text/html", "body": "Article saved" } },
					{ "type": "success", "content": { "type": "text/html", "body": "\(confirmation)" } }
				]
			}
		}
		"""
	}

	private func serveOwnReadlists(confirmation: String = "Saved to &#x27;All&#x27;") {
		StubURLProtocol.setHandler { request, _ in
			switch (request.url?.path, request.httpMethod) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", "POST"):
				return .json(201, Self.savedArticle(confirmation: confirmation))
			case ("/queue", _):
				return .json(200, Self.readlistCollection(current: "/queue"))
			default:
				return .json(404, "{}")
			}
		}
	}

	private nonisolated func saveBodies() -> [[String: Any]] {
		StubURLProtocol.records
			.filter { $0.request.httpMethod == "POST" }
			.map { TestSupport.jsonObject($0.body) }
	}

	private func urlOnlySaver(
		store: TokenStore,
		container: URL,
		shareTarget: ShareTarget?,
		readlistChooser: ReadlistChoosing
	) -> SaveSharedPage {
		makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
			container: container,
			shareTarget: shareTarget,
			readlistChooser: readlistChooser
		)
	}

	func testABuildWithNoAppGroupSavesIntoTheMainReadlistWithoutAsking() async throws {
		let store = TestSupport.loggedInStore()
		let chooser = FakeReadlistChooser { Set($0) }
		serveOwnReadlists()

		var reported: [ServerMessage] = []
		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: nil,
			readlistChooser: chooser
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(
			chooser.offered, [],
			"an answer nothing could remember would be asked on every share, so the question is not asked at all"
		)
		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertNil(body["readlists"], "the save goes out into the main readlist alone")
		XCTAssertEqual(outcome, .saved(reported), "and the share still lands; only the readlist question is gone")
	}

	func testAsksOnceWhichReadlistsToSaveIntoAndSendsEveryTickedOne() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		let chooser = FakeReadlistChooser { Set($0) }
		serveOwnReadlists(confirmation: "Saved to &#x27;Work&#x27; and &#x27;Home&#x27;")

		var reported: [ServerMessage] = []
		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(
			chooser.offered.map { $0.map(\.label) }, [["All", "Work", "Home"]],
			"the reader is asked once, and every readlist the server advertised is on the list"
		)
		XCTAssertEqual(
			shareTarget.hrefs, ["/queue?queue=work", "/queue?queue=home"],
			"every tick is recorded, so no later share asks again"
		)
		XCTAssertEqual(readPaths(), ["/", "/queue"], "the journey reads the entry point and the collection it answers with")
		XCTAssertEqual(savePaths(), ["/queue"], "and posts the save to that collection's own action")
		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(
			body["readlists"] as? [String], ["/queue?queue=home", "/queue?queue=work"],
			"the hrefs the server advertised ride the save verbatim, so it is filed into both readlists"
		)
		XCTAssertEqual(
			reported.map(\.plainText), ["Article saved", "Saved to 'Work' and 'Home'"],
			"the server names every readlist it filed the link into, escaped on the wire and shown as text"
		)
		XCTAssertEqual(outcome, .saved(reported), "the outcome carries the same server confirmation the sheet painted")
	}

	func testDoneWithNothingTickedIsAnAnswerAndSavesTheRequestReadlistsNeverChanged() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		let chooser = FakeReadlistChooser { _ in [] }
		serveOwnReadlists()

		var reported: [ServerMessage] = []
		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(chooser.offered.map { $0.map(\.label) }, [["All", "Work", "Home"]])
		XCTAssertEqual(shareTarget.hrefs, [], "Done with nothing ticked leaves no readlist claiming shares")
		XCTAssertTrue(
			shareTarget.isDecided,
			"but it is still an answer, so the shares that follow ask nothing"
		)
		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(
			body.keys.sorted(), ["url"],
			"with nothing ticked the save carries no readlists key at all"
		)
		XCTAssertEqual(reported.map(\.plainText), ["Article saved", "Saved to 'All'"])
		XCTAssertEqual(outcome, .saved(reported))
	}

	func testDoesNotAskAReaderWhoKeepsOnlyTheMainlineReadlist() async throws {
		let store = TestSupport.loggedInStore()
		let container = TestSupport.temporaryContainer()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		let chooser = FakeReadlistChooser { Set($0) }
		let onlyAll = "{ \"label\": \"All\", \"rel\": \"current\", \"href\": \"/queue\" }"
		StubURLProtocol.setHandler { request, _ in
			switch request.url?.path {
			case "/":
				return .redirect(to: "/queue")
			case "/queue":
				return request.httpMethod == "POST"
					? .json(201, Fixtures.article(id: "url-saved"))
					: .json(200, Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], readlistsJSON: onlyAll))
			default:
				return .json(404, "{}")
			}
		}

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: container,
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(
			chooser.offered, [],
			"the mainline readlist is the only one there is, and every save is already in it"
		)
		XCTAssertEqual(shareTarget.hrefs, [], "nothing was ticked, so nothing is recorded")
		XCTAssertEqual(readPaths(), ["/", "/queue"])
	}

	func testOffersTheMainlineReadlistLockedAndNeverRecordsIt() async throws {
		let store = TestSupport.loggedInStore()
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		let shareTarget = ShareTarget(container: container)
		let chooser = FakeReadlistChooser { Set($0) }
		serveOwnReadlists(confirmation: "Saved to &#x27;Work&#x27; and &#x27;Home&#x27;")

		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		_ = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		let offered = try XCTUnwrap(chooser.offered.first)
		XCTAssertEqual(
			offered.first, .always(label: "All"),
			"the first-run list says out loud that a share lands in the whole queue whatever else is ticked"
		)
		XCTAssertEqual(
			offered.compactMap(\.choice).map(\.label), ["Work", "Home"],
			"but it names no readlist, so a reader who ticks every row on offer still cannot pick it"
		)
		XCTAssertEqual(
			ShareTarget(container: container).hrefs, ["/queue?queue=work", "/queue?queue=home"],
			"so the mainline href never reaches the answer the extension leaves for the app"
		)
		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(
			body["readlists"] as? [String], ["/queue?queue=home", "/queue?queue=work"],
			"and the save names only the readlists the server would actually file it into"
		)
	}

	func testScrubsAMainlineHrefAnOlderBuildRecordedBeforeTheSaveGoesOut() async throws {
		let store = TestSupport.loggedInStore()
		let defaults = TestSupport.ephemeralDefaults()
		defaults.set("/queue", forKey: "shareTarget.readlistHref")
		defaults.set(true, forKey: "shareTarget.decided")
		let container = AppGroupContainer(url: TestSupport.temporaryContainer())
		let shareTarget = ShareTarget(container: container).adoptingLegacy {
			SharedArticlesDropChoice.recordedByAnEarlierBuild(in: defaults)
		}
		let chooser = FakeReadlistChooser { Set($0) }
		serveOwnReadlists()

		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		var reported: [ServerMessage] = []
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(
			ShareTarget(container: container).hrefs, ["/queue"],
			"precondition: a reader who tapped All on a build that offered it carries that href across the upgrade"
		)
		XCTAssertEqual(chooser.offered, [], "they answered once already, so the upgrade does not ask again")
		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(
			body.keys.sorted(), ["url"],
			"and the href the server would ignore anyway is kept off the wire rather than sent silently"
		)
		XCTAssertEqual(reported.map(\.plainText), ["Article saved", "Saved to 'All'"])
		XCTAssertEqual(outcome, .saved(reported))
	}

	func testDoesNotAskWhenTheServerAdvertisesNoReadlists() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		let chooser = FakeReadlistChooser { Set($0) }
		serveReadlistAndSave()

		let saver = makeSaver(
			store: store,
			captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: "<html>hi</html>", title: "Captured", mediaType: nil, mainFrameStatus: 200)),
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .savedAwaitingUpload([]))
		XCTAssertEqual(chooser.offered, [], "a server that predates the readlist channel must never make the sheet ask")
		XCTAssertEqual(shareTarget.hrefs, [])
	}

	func testDoesNotAskAReaderWhoAnsweredWithNothingTicked() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		shareTarget.record(hrefs: [])
		let chooser = FakeReadlistChooser { Set($0) }
		serveOwnReadlists()

		var reported: [ServerMessage] = []
		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(
			chooser.offered, [],
			"unticking every box is an answer, so the sheet asks nothing on the shares that follow"
		)
		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(body.keys.sorted(), ["url"], "and the save goes wherever the server files an unaddressed one")
		XCTAssertEqual(shareTarget.hrefs, [], "the share leaves the reader's answer as they left it")
		XCTAssertEqual(reported.map(\.plainText), ["Article saved", "Saved to 'All'"])
		XCTAssertEqual(outcome, .saved(reported))
	}

	func testSendsEveryRecordedTickWithoutAsking() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		shareTarget.record(hrefs: ["/queue?queue=work", "/queue?queue=home"])
		let chooser = FakeReadlistChooser { Set($0) }
		serveOwnReadlists(confirmation: "Saved to &#x27;Work&#x27; and &#x27;Home&#x27;")

		var reported: [ServerMessage] = []
		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(chooser.offered, [], "a recorded answer is never re-asked")
		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(
			body["readlists"] as? [String], ["/queue?queue=home", "/queue?queue=work"],
			"the ticks the reader left in the app are the ones this share carries"
		)
		XCTAssertEqual(reported.map(\.plainText), ["Article saved", "Saved to 'Work' and 'Home'"])
		XCTAssertEqual(outcome, .saved(reported))
	}

	func testSendsATickedReadlistTheServerNoLongerAdvertises() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		shareTarget.record(hrefs: ["/queue?queue=gone"])
		let chooser = FakeReadlistChooser { Set($0) }
		serveOwnReadlists()

		var reported: [ServerMessage] = []
		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(
			body["readlists"] as? [String], ["/queue?queue=gone"],
			"the stored href is sent as-is; the client never inspects it, and the server decides where the save lands"
		)
		XCTAssertEqual(chooser.offered, [], "a deleted readlist is not a reason to ask again")
		XCTAssertEqual(
			shareTarget.hrefs, ["/queue?queue=gone"],
			"only sign-out clears the answer: a readlist that stopped existing must not rewrite it"
		)
		XCTAssertEqual(reported.map(\.plainText), ["Article saved", "Saved to 'All'"])
		XCTAssertEqual(outcome, .saved(reported))
	}

	func testSendsNoReadlistFieldWhenTheActionDeclaresNone() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		shareTarget.record(hrefs: ["/queue?queue=work"])
		StubURLProtocol.setHandler { request, _ in
			switch (request.url?.path, request.httpMethod) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", "POST"):
				return .json(201, Self.savedArticle(confirmation: "Saved to &#x27;All&#x27;"))
			case ("/queue", _):
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1")],
					readlistsJSON: Self.ownReadlists(current: "/queue")
				))
			default:
				return .json(404, "{}")
			}
		}

		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: FakeReadlistChooser { Set($0) }
		)
		_ = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(
			body.keys.sorted(), ["url"],
			"a save action that declares no readlists field is sent none, whatever the reader ticked"
		)
		XCTAssertEqual(shareTarget.hrefs, ["/queue?queue=work"], "and the reader's answer is kept for a server that asks for it")
	}

	func testAsksAgainOnceTheRecordedAnswerIsForgotten() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		shareTarget.record(hrefs: ["/queue?queue=work"])
		shareTarget.forget()
		let chooser = FakeReadlistChooser { Set($0.filter { $0.label == "Work" }) }
		serveOwnReadlists(confirmation: "Saved to &#x27;Work&#x27;")

		var reported: [ServerMessage] = []
		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(
			chooser.offered.map { $0.map(\.label) }, [["All", "Work", "Home"]],
			"sign-out forgets the answer, so the next account on the device is asked rather than inheriting it"
		)
		XCTAssertEqual(shareTarget.hrefs, ["/queue?queue=work"])
		let body = try XCTUnwrap(saveBodies().first)
		XCTAssertEqual(body["readlists"] as? [String], ["/queue?queue=work"])
		XCTAssertEqual(reported.map(\.plainText), ["Article saved", "Saved to 'Work'"])
		XCTAssertEqual(outcome, .saved(reported))
	}

	func testTheRetryPastTheCacheCarriesTheSameTicks() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		shareTarget.record(hrefs: ["/queue?queue=work"])
		var reads = 0
		StubURLProtocol.setHandler { request, _ in
			switch (request.url?.path, request.httpMethod) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", "GET"):
				reads += 1
				return .json(200, Fixtures.collection(
					entitiesJSON: [Fixtures.article(id: "a1")],
					actionsJSON: Self.saveArticleActionJSON(href: reads == 1 ? "/queue/save-v1" : "/queue"),
					readlistsJSON: Self.ownReadlists(current: "/queue")
				))
			case ("/queue/save-v1", "POST"):
				return .json(410, "{}")
			case ("/queue", "POST"):
				return .json(201, Self.savedArticle(confirmation: "Saved to &#x27;Work&#x27;"))
			default:
				return .json(404, "{}")
			}
		}

		var reported: [ServerMessage] = []
		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: FakeReadlistChooser { Set($0) }
		)
		let outcome = await saver.run(
			url: URL(string: "https://example.com/post")!,
			fallbackTitle: nil,
			sharedPdf: nil,
			onSaved: { reported = $0 }
		)

		XCTAssertEqual(savePaths(), ["/queue/save-v1", "/queue"], "the save is retried against the freshly discovered action")
		XCTAssertEqual(
			saveBodies().map { $0["readlists"] as? [String] },
			[["/queue?queue=work"], ["/queue?queue=work"]],
			"and the retry files the link into the same readlists the reader ticked"
		)
		XCTAssertEqual(reported.map(\.plainText), ["Article saved", "Saved to 'Work'"])
		XCTAssertEqual(outcome, .saved(reported))
	}

	func testRecordsTheAnswerBeforeTheSaveSoAFailedShareStillRemembersIt() async throws {
		let store = TestSupport.loggedInStore()
		let shareTarget = ShareTarget(container: AppGroupContainer(url: TestSupport.temporaryContainer()))
		let chooser = FakeReadlistChooser { Set($0.filter { $0.label == "Work" }) }
		StubURLProtocol.setHandler { request, _ in
			switch (request.url?.path, request.httpMethod) {
			case ("/", _):
				return .redirect(to: "/queue")
			case ("/queue", "POST"):
				return .json(500, "{}")
			case ("/queue", _):
				return .json(200, Self.readlistCollection(current: "/queue"))
			default:
				return .json(404, "{}")
			}
		}

		let saver = urlOnlySaver(
			store: store,
			container: TestSupport.temporaryContainer(),
			shareTarget: shareTarget,
			readlistChooser: chooser
		)
		let outcome = await saver.run(url: URL(string: "https://example.com/post")!, fallbackTitle: nil, sharedPdf: nil)

		XCTAssertEqual(outcome, .failed("Server error 500."))
		XCTAssertEqual(
			shareTarget.hrefs, ["/queue?queue=work"],
			"the answer is recorded before the save, so a share the server refuses still remembers where the reader wanted it"
		)
		XCTAssertEqual(
			chooser.offered.map { $0.map(\.label) }, [["All", "Work", "Home"]],
			"the reader is asked once for the whole journey, not again for the retry"
		)
	}
}

@MainActor
final class FirstClaimTests: XCTestCase {
	func testTheFirstRacerTakesTheClaim() {
		XCTAssertTrue(FirstClaim().take())
	}

	func testEveryRacerAfterTheFirstIsRefused() {
		let claim = FirstClaim()

		XCTAssertTrue(claim.take())
		XCTAssertFalse(claim.take(), "a second resume of the same continuation would trap")
		XCTAssertFalse(claim.take())
	}
}

extension SaveSharedPageTests {
	func testSaveSuccessAndQueuedAndLimitedResultsOfferTheServerLinkWithoutOpeningIt() async throws {
		let messages = #""messages":[{"type":"warning","content":{"type":"text/html","body":"Allowance used"}}]"#
		for (status, properties) in [
			(201, #""id":"saved","url":"https://example.org/article","# + messages),
			(409, messages),
			(429, #""code":"daily_save_limit","message":"Allowance used""#),
		] {
			StubURLProtocol.reset()
			serveReadlistAndSave { request in
				guard request.url?.path == "/queue" else { return nil }
				let actions = Fixtures.collectionActions + #",{"name":"create-session","href":"/mint-here","method":"POST"}"#
				if request.httpMethod == "GET" { return .json(200, Fixtures.collection(entitiesJSON: [], actionsJSON: actions)) }
				return .json(status, """
				{"properties":{\(properties)},"links":[null,{"rel":["related","account"],"title":"Account","href":"/next?platform=ios"}]}
				""")
			}
			let saver = makeSaver(store: TestSupport.loggedInStore(),
				captor: FakeHTMLCaptor(page: CapturedPage(rawHtml: nil, title: nil, mediaType: nil, mainFrameStatus: nil)),
				container: TestSupport.temporaryContainer())
			var links: [ShareRelatedLink] = []
			let outcome = await saver.run(url: URL(string: "https://example.org/article")!, fallbackTitle: nil,
				sharedPdf: nil, onRelated: { links.append($0) })
			XCTAssertEqual(links.map(\.title), ["Account"])
			XCTAssertEqual(links.first?.url.absoluteString, AppConfig.serverBaseURL + "/next?platform=ios")
			XCTAssertEqual(links.first?.session?.href, "/mint-here")
			XCTAssertTrue(StubURLProtocol.records(path: "/mint-here").isEmpty)
			XCTAssertEqual(urlOnlyPosts().count, 1)
			let presentation = ShareStatusPresentation(outcome: outcome)
			XCTAssertEqual(presentation.subtitle ?? presentation.message, "Allowance used")
			if status == 429 { XCTAssertEqual(outcome, .dailySaveLimitReached("Allowance used")) }
		}
	}
}

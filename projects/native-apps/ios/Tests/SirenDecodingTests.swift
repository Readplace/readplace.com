import XCTest
@testable import Readplace

final class SirenDecodingTests: XCTestCase {
	/// A fixed UTC instant, for asserting a parsed date equals a known point in
	/// time rather than merely being non-nil.
	static func utc(_ year: Int, _ month: Int, _ day: Int, _ hour: Int, _ minute: Int, _ second: Int) -> Date {
		var calendar = Calendar(identifier: .gregorian)
		calendar.timeZone = TimeZone(identifier: "UTC")!
		return calendar.date(from: DateComponents(
			year: year, month: month, day: day, hour: hour, minute: minute, second: second
		))!
	}

	private func decodeCollection(_ json: String) throws -> SirenCollection {
		try JSONDecoder().decode(SirenCollection.self, from: Data(json.utf8))
	}

	private func decodeEntity(_ json: String) throws -> SirenEntity {
		try JSONDecoder().decode(SirenEntity.self, from: Data(json.utf8))
	}

	func testRichArticleMapsAllFields() throws {
		let entity = try decodeEntity(Fixtures.article())
		let article = try XCTUnwrap(Article(entity: entity))
		XCTAssertEqual(article.id, "a1")
		XCTAssertEqual(article.url, "https://example.com/post")
		XCTAssertEqual(article.title, "A Title")
		XCTAssertEqual(article.siteName, "Example")
		XCTAssertEqual(article.excerpt, "An excerpt.")
		XCTAssertEqual(article.imageURL?.absoluteString, "https://example.com/img.png")
		XCTAssertEqual(article.readTimeLabel, "~6 min read")
		XCTAssertFalse(article.isRead)
		let updateStatus = try XCTUnwrap(article.actions.first { $0.name == "update-status" })
		XCTAssertEqual(updateStatus.href, "/queue/a1/status")
		XCTAssertEqual(updateStatus.method, "POST")
		XCTAssertEqual(updateStatus.type, "application/x-www-form-urlencoded")
		XCTAssertEqual(updateStatus.fields?.first?.name, "status")
		XCTAssertEqual(article.readHref, "/queue/a1/view")
		XCTAssertEqual(article.savedAt, SirenDecodingTests.utc(2026, 5, 30, 10, 0, 0),
			"the fixture's savedAt (2026-05-30T10:00:00.000Z) parses to that exact instant")
	}

	func testAnEnrichedArticleDoesNotEqualItsStubOfTheSameId() throws {
		let stub = try XCTUnwrap(Article(entity: try decodeEntity(Fixtures.article(
			title: "Article from example.com",
			excerpt: "Saved from example.com.",
			imageUrl: nil
		))))
		let enriched = try XCTUnwrap(Article(entity: try decodeEntity(Fixtures.article(
			title: "The Real Headline",
			excerpt: "The real excerpt."
		))))

		XCTAssertEqual(stub.id, enriched.id, "precondition: enrichment keeps the row's identity")
		XCTAssertNotEqual(
			stub, enriched,
			"a row carries its content in its value, so a list that swapped in the enriched page repaints it"
		)
	}

	func testTwoDecodesOfTheSameEntityAreEqual() throws {
		let entity = Fixtures.article()
		let first = try XCTUnwrap(Article(entity: try decodeEntity(entity)))
		let second = try XCTUnwrap(Article(entity: try decodeEntity(entity)))

		XCTAssertEqual(
			first, second,
			"an unchanged row re-read from the server is the same value, so the list leaves it alone"
		)
	}

	func testArticleAffordancesIterateAdvertisedActionsInWireOrder() throws {
		// One control per advertised, invokable action — built by iterating, never
		// by matching a known name — so a newly-advertised item action renders.
		let json = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"actions": [
				{ "name": "update-status", "title": "Mark read", "href": "/queue/x/status", "method": "POST" },
				{ "name": "delete", "title": "Delete", "href": "/queue/x/delete", "method": "POST" },
				{ "name": "archive", "title": "Archive", "href": "/queue/x/archive", "method": "POST" }
			] }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertEqual(
			article.affordances.map(\.token), ["update-status", "delete", "archive"],
			"a never-before-seen action (archive) still becomes a control via the loop"
		)
		XCTAssertEqual(article.affordances.map(\.label), ["Mark read", "Delete", "Archive"])
	}

	func testRowControlsDropAFieldRequiringItemActionWithNoServerValue() throws {
		// A future item action that requires a field the server didn't pre-fill is not
		// invokable from a bare control, so the row must not surface it as a swipe that
		// would error on tap. `delete` (field-less) and `update-status` (its only field
		// carries a server value) stay.
		let json = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"actions": [
				{ "name": "update-status", "title": "Mark read", "href": "/queue/x/status", "method": "POST", "fields": [{ "name": "status", "type": "text", "value": "read" }] },
				{ "name": "delete", "title": "Delete", "href": "/queue/x/delete", "method": "POST" },
				{ "name": "annotate", "title": "Annotate", "href": "/queue/x/annotate", "method": "POST", "fields": [{ "name": "note", "type": "text" }] }
			] }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertEqual(
			article.affordances.map(\.token), ["update-status", "delete", "annotate"],
			"every advertised item action with an href becomes an affordance"
		)
		XCTAssertEqual(
			article.rowControls.map(\.token), ["update-status", "delete"],
			"a field-requiring item action with no server value is not bare-invokable, so the row drops it"
		)
	}

	func testRowControlsSurfaceASemanticLinkButNotTheReadOrStructuralLinks() throws {
		// Every non-structural, non-`read` item link becomes a discrete row control, so
		// a future item link (e.g. `share`) renders instead of being discarded — while
		// the `read` link (the row's primary tap target) and structural plumbing (an
		// `item` link) stay out.
		let json = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"links": [
				{ "rel": ["read"], "href": "/queue/x/view", "title": "Read" },
				{ "rel": ["item"], "href": "/queue/x" },
				{ "rel": ["share"], "href": "/queue/x/share", "title": "Share" }
			] }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertEqual(
			article.rowControls.compactMap(\.link).map { $0.rel.first }, ["share"],
			"the semantic share link is surfaced; the read tap-target and the structural item link are not"
		)
		XCTAssertEqual(article.readHref, "/queue/x/view", "the read link still drives the row's primary tap target")
	}

	func testRowControlsSkipATitlelessUnrecognisedItemActionButRenderATitledOne() throws {
		let json = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"actions": [
				{ "name": "update-status", "href": "/queue/x/status", "method": "POST", "fields": [{ "name": "status", "type": "text", "value": "read" }] },
				{ "name": "pin", "title": "Pin", "href": "/queue/x/pin", "method": "POST" },
				{ "name": "mint-token", "href": "/queue/x/mint", "method": "POST" }
			] }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertEqual(
			article.rowControls.map(\.token), ["update-status", "pin"],
			"a recognised token renders without a title and a titled unknown renders with the default look; a title-less unknown is a machine capability the row never surfaces as a swipe"
		)
	}

	func testRowControlsSkipATitlelessUnrecognisedItemLinkButRenderATitledOne() throws {
		let json = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"links": [
				{ "rel": ["share"], "href": "/queue/x/share", "title": "Share" },
				{ "rel": ["provenance"], "href": "/queue/x/provenance" }
			] }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertEqual(
			article.rowControls.compactMap(\.link).map { $0.rel.first }, ["share"],
			"the same machine-capability rule the toolbar applies: a title-less link the client doesn't recognise is not a row control"
		)
	}

	func testFullSwipeControlIsTheLoneRowActionOnly() throws {
		let loneAction = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"actions": [
				{ "name": "update-status", "title": "Mark read", "href": "/queue/x/status", "method": "POST", "fields": [{ "name": "status", "type": "text", "value": "read" }] }
			] }
		"""
		let loneArticle = try XCTUnwrap(Article(entity: try decodeEntity(loneAction)))
		XCTAssertEqual(loneArticle.fullSwipeControl?.token, "update-status")

		let loneDelete = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"actions": [ { "name": "delete", "title": "Delete", "href": "/queue/x/delete", "method": "POST" } ] }
		"""
		let deleteArticle = try XCTUnwrap(Article(entity: try decodeEntity(loneDelete)))
		XCTAssertEqual(deleteArticle.fullSwipeControl?.token, "delete")
		XCTAssertEqual(
			ItemRoute.route(for: try XCTUnwrap(deleteArticle.fullSwipeControl)),
			.confirmDestructive(try XCTUnwrap(deleteArticle.fullSwipeControl?.action))
		)

		let twoControls = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"actions": [
				{ "name": "update-status", "title": "Mark read", "href": "/queue/x/status", "method": "POST", "fields": [{ "name": "status", "type": "text", "value": "read" }] },
				{ "name": "delete", "title": "Delete", "href": "/queue/x/delete", "method": "POST" }
			] }
		"""
		let twoArticle = try XCTUnwrap(Article(entity: try decodeEntity(twoControls)))
		XCTAssertEqual(twoArticle.rowControls.count, 2)
		XCTAssertNil(twoArticle.fullSwipeControl)

		let loneLink = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"links": [ { "rel": ["share"], "href": "/queue/x/share", "title": "Share" } ] }
		"""
		let linkArticle = try XCTUnwrap(Article(entity: try decodeEntity(loneLink)))
		XCTAssertEqual(linkArticle.rowControls.count, 1)
		XCTAssertNil(linkArticle.fullSwipeControl)

		let noControls = """
		{ "properties": { "id": "x", "url": "https://example.com/x" } }
		"""
		let bareArticle = try XCTUnwrap(Article(entity: try decodeEntity(noControls)))
		XCTAssertNil(bareArticle.fullSwipeControl)
	}

	func testAffordanceLabelFallsBackToHumanizedTokenWhenServerSendsNoTitle() throws {
		let action = SirenAction(name: "update-status", href: "/x", method: "POST", title: nil, type: nil, fields: nil)
		let affordance = try XCTUnwrap(Affordance(action: action))
		XCTAssertEqual(
			affordance.label, "Update Status",
			"a title-less action renders a humanized token, not the raw wire slug"
		)
	}

	func testArticleCarriesTheServerReadTimeLabelVerbatim() throws {
		let json = """
		{ "properties": {
			"id": "x", "url": "https://example.com/x",
			"readTime": { "value": "12", "label": "~12 min read" }
		} }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertEqual(
			article.readTimeLabel, "~12 min read",
			"the server owns the wording, so the client renders its label as sent"
		)
	}

	func testArticleWithoutReadTimeHasNoReadTimeLabel() throws {
		let json = """
		{ "properties": { "id": "x", "url": "https://example.com/x" } }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertNil(
			article.readTimeLabel,
			"a server that never sends readTime decodes cleanly and the row omits the segment"
		)
	}

	func testNullReadTimeHasNoReadTimeLabel() throws {
		let article = try XCTUnwrap(Article(entity: try decodeEntity(Fixtures.article(readTime: nil))))
		XCTAssertNil(article.readTimeLabel, "an uncrawled stub sends readTime: null and shows no read time")
	}

	func testNullImageAndReadAtAreTolerated() throws {
		let entity = try decodeEntity(Fixtures.article(imageUrl: nil, readAt: nil))
		let article = try XCTUnwrap(Article(entity: entity))
		XCTAssertNil(article.imageURL)
		XCTAssertFalse(article.isRead)
	}

	// The next two exercise the fallback derivation used only for an older server
	// that doesn't emit the explicit read-state (the fixture omits `isRead`).
	func testAnArticleCarriesTheContentStateTheServerNamed() throws {
		let states = try ["available", "processing", "unavailable"].map {
			try XCTUnwrap(Article(entity: decodeEntity(Fixtures.article(contentState: $0)))).contentState
		}
		XCTAssertEqual(states, [.available, .processing, .unavailable])
	}

	func testAnArticleWithoutAContentStateHasNone() throws {
		let article = try XCTUnwrap(Article(entity: decodeEntity(Fixtures.article())))
		XCTAssertNil(article.contentState, "an older server names no state, and an absent state is never read as missing content")
	}

	func testAnUnknownContentStateDecodesAsNoneWithoutFailingTheArticle() throws {
		let article = try XCTUnwrap(Article(entity: decodeEntity(Fixtures.article(id: "a9", contentState: "archived"))))
		XCTAssertEqual(article.id, "a9")
		XCTAssertNil(article.contentState)
	}

	func testStatusReadMarksAsReadWhenServerOmitsIsRead() throws {
		let entity = try decodeEntity(Fixtures.article(status: "read"))
		let article = try XCTUnwrap(Article(entity: entity))
		XCTAssertTrue(article.isRead)
	}

	func testReadAtImpliesReadWhenServerOmitsIsRead() throws {
		let entity = try decodeEntity(Fixtures.article(status: "unread", readAt: "2026-05-31T09:00:00.000Z"))
		let article = try XCTUnwrap(Article(entity: entity))
		XCTAssertTrue(article.isRead)
	}

	func testServerIsReadWinsOverTheStatusVocabulary() throws {
		// The server says not-read even though `status` is "read": the explicit
		// boolean is the client's read-state, not the status literal.
		let entity = try decodeEntity(Fixtures.article(status: "read", isRead: false))
		let article = try XCTUnwrap(Article(entity: entity))
		XCTAssertFalse(article.isRead)
	}

	func testServerIsReadTrueMarksReadRegardlessOfStatus() throws {
		let entity = try decodeEntity(Fixtures.article(status: "unread", readAt: nil, isRead: true))
		let article = try XCTUnwrap(Article(entity: entity))
		XCTAssertTrue(article.isRead)
	}

	func testMinimalEntityFallsBackTitleToURL() throws {
		let json = """
		{ "properties": { "id": "x", "url": "https://example.com/x" } }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertEqual(article.title, "https://example.com/x")
		XCTAssertNil(article.siteName)
		XCTAssertTrue(article.affordances.isEmpty, "no advertised actions ⇒ no item controls")
		XCTAssertNil(article.readHref)
	}

	func testUpdateStatusActionDecodesWithFieldValue() throws {
		let json = """
		{ "name": "update-status", "href": "/queue/a1/status", "method": "POST", "type": "application/x-www-form-urlencoded", "fields": [{ "name": "status", "type": "text", "value": "read" }] }
		"""
		let action = try JSONDecoder().decode(SirenAction.self, from: Data(json.utf8))
		XCTAssertEqual(action.name, "update-status")
		XCTAssertEqual(action.fields?.first?.name, "status")
		XCTAssertEqual(action.fields?.first?.value, "read")
	}

	func testActionWithoutMethodDefaultsToGET() throws {
		// Siren defaults an action's method to GET when omitted; a method-less but
		// otherwise valid action must decode (as GET), never fail the surrounding decode.
		let json = """
		{ "name": "search", "href": "/queue" }
		"""
		let action = try JSONDecoder().decode(SirenAction.self, from: Data(json.utf8))
		XCTAssertEqual(action.method, "GET")
	}

	func testFieldDecodesAStringValue() throws {
		let json = """
		{ "name": "status", "type": "text", "value": "read" }
		"""
		let field = try JSONDecoder().decode(SirenField.self, from: Data(json.utf8))
		XCTAssertEqual(field.value, "read")
	}

	func testFieldCoercesAWholeNumberValueToAStringWithoutADecimalPoint() throws {
		// A server may declare a numeric field value (e.g. "page": 2); coerce it to its
		// string form so the generic invoker posts "2", not "2.0", and the value isn't
		// dropped.
		let json = """
		{ "name": "page", "type": "number", "value": 2 }
		"""
		let field = try JSONDecoder().decode(SirenField.self, from: Data(json.utf8))
		XCTAssertEqual(field.value, "2")
	}

	func testFieldCoercesAFractionalNumberValueToAString() throws {
		let json = """
		{ "name": "ratio", "type": "number", "value": 1.5 }
		"""
		let field = try JSONDecoder().decode(SirenField.self, from: Data(json.utf8))
		XCTAssertEqual(field.value, "1.5")
	}

	func testFieldWithNoValueDecodesAsNil() throws {
		let json = """
		{ "name": "url", "type": "url" }
		"""
		let field = try JSONDecoder().decode(SirenField.self, from: Data(json.utf8))
		XCTAssertNil(field.value)
	}

	func testEmptyTitleFallsBackToURL() throws {
		let article = try XCTUnwrap(Article(entity: try decodeEntity(Fixtures.article(title: ""))))
		XCTAssertEqual(article.title, "https://example.com/post")
	}

	func testEntityWithoutPropertiesYieldsNil() throws {
		let json = """
		{ "class": ["article"], "links": [] }
		"""
		XCTAssertNil(Article(entity: try decodeEntity(json)))
	}

	func testHrefLessLinkAndActionDecodeAndAreUnactionable() throws {
		// A link or action the server advertises without an href must not fail the
		// decode; it is simply kept and treated as unactionable.
		let json = """
		{ "properties": { "id": "x", "url": "https://example.com/x" },
			"links": [{ "rel": ["read"] }],
			"actions": [{ "name": "update-status", "method": "POST" }] }
		"""
		let article = try XCTUnwrap(Article(entity: try decodeEntity(json)))
		XCTAssertNil(article.readHref, "a read link with no href leaves the row unopenable")
		XCTAssertTrue(
			article.affordances.isEmpty,
			"an action with no href is kept but unactionable, so it produces no control"
		)
	}

	func testCollectionDropsUnusableEntities() throws {
		let json = Fixtures.collection(entitiesJSON: [
			Fixtures.article(id: "good"),
			"{ \"class\": [\"article\"] }",
		], total: 2)
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.articles.map(\.id), ["good"])
	}

	func testCollectionDropsAMalformedActionButKeepsValidOnes() throws {
		// One malformed action (missing the required `name`) is dropped, not allowed
		// to blank the whole page — every other advertised control still renders. The
		// page loops all advertised actions, so atomic decoding would let one bad
		// action take down the collection.
		let valid = "{ \"name\": \"save-article\", \"title\": \"Save a link\", \"href\": \"/queue\", \"method\": \"POST\" }"
		let malformed = "{ \"href\": \"/x\", \"method\": \"POST\" }"
		let json = Fixtures.collection(entitiesJSON: [Fixtures.article()], actionsJSON: "\(valid), \(malformed)")
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(
			page.affordances.compactMap(\.action).map(\.name), ["save-article"],
			"a malformed action is dropped; the valid ones still render"
		)
	}

	func testCollectionDropsAMalformedEntityButKeepsValidOnes() throws {
		// An entity whose properties are present but malformed (missing the required
		// `id`) is dropped at decode rather than failing the whole collection —
		// distinct from an entity with no properties at all (above), which decodes
		// fine and is dropped later by Article.init?.
		let malformedEntity = "{ \"properties\": { \"url\": \"https://example.com/x\" } }"
		let json = Fixtures.collection(entitiesJSON: [Fixtures.article(id: "good"), malformedEntity], total: 2)
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.articles.map(\.id), ["good"], "a malformed entity is dropped, not page-blanking")
	}

	func testCollectionDropsAMalformedLinkButKeepsPagination() throws {
		// A malformed link (missing the required `rel`) is dropped while the valid
		// navigation links still resolve, so one bad link can't break pagination.
		let json = Fixtures.collection(
			entitiesJSON: [Fixtures.article()],
			extraLinks: ", { \"href\": \"/broken\" }, { \"rel\": [\"next\"], \"href\": \"/queue?page=2\" }",
			page: 1
		)
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.nextHref, "/queue?page=2", "a malformed link is dropped; valid links still resolve")
	}

	func testCollectionExposesAffordances() throws {
		let json = Fixtures.collection(entitiesJSON: [Fixtures.article()])
		let page = ReadlistPage(collection: try decodeCollection(json))
		// The complete set of advertised collection actions, labelled by the server's
		// title. The toolbar derives its own presentable subset from this client-side;
		// the share-sheet save journey resolves its bespoke action from it by name.
		let actionAffordances = page.affordances.filter { $0.action != nil }
		XCTAssertEqual(
			actionAffordances.compactMap(\.action).map(\.name),
			["save-article", "save-content", "search"]
		)
		XCTAssertEqual(
			actionAffordances.map(\.label),
			["Save a link", "Save a file", "Search"]
		)
	}

	func testCollectionActionNamedSelectsTheBespokeSaveActionForTheShareSheet() throws {
		// The share-sheet save journey still resolves a specific save action by name
		// to build its bespoke body — the contract's sanctioned exception for
		// special-body actions, distinct from the looped toolbar rendering.
		let json = Fixtures.collection(entitiesJSON: [Fixtures.article()])
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.action(named: "save-content")?.href, "/queue/save-content")
		XCTAssertEqual(page.action(named: "save-article")?.href, "/queue")
		XCTAssertNil(page.action(named: "no-such-action"))
	}

	func testCollectionAffordancesIncludeNavigableLinksWithUsableHref() throws {
		// A navigable save link the server might advertise becomes a toolbar control
		// too, keyed on its rel — opened, not invoked.
		let withSave = Fixtures.collection(
			entitiesJSON: [Fixtures.article()],
			extraLinks: ", { \"rel\": [\"save\"], \"href\": \"/save\", \"title\": \"Save a link\" }"
		)
		let page = ReadlistPage(collection: try decodeCollection(withSave))
		let saveLink = try XCTUnwrap(page.affordances.first { $0.link?.rel.first == "save" })
		XCTAssertEqual(saveLink.label, "Save a link")
		XCTAssertEqual(saveLink.link?.href, "/save")
	}

	func testALinkCarriesTheClassesTheServerMarkedItWith() throws {
		let json = #"{ "rel": ["next"], "href": "/queue?page=3", "class": ["offline-prefetch"] }"#
		let link = try JSONDecoder().decode(SirenLink.self, from: Data(json.utf8))
		XCTAssertEqual(link.classes, ["offline-prefetch"])
		XCTAssertEqual(link.href, "/queue?page=3")
	}

	func testALinkWithoutAClassDecodesWithNoClasses() throws {
		let json = #"{ "rel": ["next"], "href": "/queue?page=2" }"#
		let link = try JSONDecoder().decode(SirenLink.self, from: Data(json.utf8))
		XCTAssertEqual(link.classes, nil)
		XCTAssertEqual(link.href, "/queue?page=2")
	}

	func testALinkWithAMalformedClassStillDecodes() throws {
		let json = #"{ "rel": ["next"], "href": "/queue?page=2", "class": "offline-prefetch" }"#
		let link = try JSONDecoder().decode(SirenLink.self, from: Data(json.utf8))
		XCTAssertEqual(link.classes, nil)
		XCTAssertEqual(link.href, "/queue?page=2")
	}

	func testAPageSaysWhetherItsNextLinkIsMarkedAsAnOfflinePrefetch() throws {
		let marked = Fixtures.collection(
			entitiesJSON: [Fixtures.article()],
			extraLinks: ", { \"rel\": [\"next\"], \"href\": \"/queue?page=2\", \"class\": [\"offline-prefetch\"] }"
		)
		let markedPage = ReadlistPage(collection: try decodeCollection(marked))
		XCTAssertEqual(markedPage.nextHref, "/queue?page=2")
		XCTAssertEqual(markedPage.nextIsOfflinePrefetch, true)

		let unmarked = Fixtures.collection(
			entitiesJSON: [Fixtures.article()],
			extraLinks: ", { \"rel\": [\"next\"], \"href\": \"/queue?page=2\", \"class\": [\"other\"] }"
		)
		XCTAssertEqual(ReadlistPage(collection: try decodeCollection(unmarked)).nextIsOfflinePrefetch, false)
		XCTAssertEqual(
			ReadlistPage(collection: try decodeCollection(Fixtures.collection(entitiesJSON: []))).nextIsOfflinePrefetch, false
		)
	}

	func testPaginationLinks() throws {
		let withNext = Fixtures.collection(
			entitiesJSON: [Fixtures.article()],
			extraLinks: ", { \"rel\": [\"next\"], \"href\": \"/queue?page=2\" }",
			page: 1
		)
		let page = ReadlistPage(collection: try decodeCollection(withNext))
		XCTAssertEqual(page.nextHref, "/queue?page=2")

		let noNext = Fixtures.collection(entitiesJSON: [Fixtures.article()])
		let lastPage = ReadlistPage(collection: try decodeCollection(noNext))
		XCTAssertNil(lastPage.nextHref)
	}

	func testEmptyCollection() throws {
		let json = """
		{ "class": ["collection", "articles"], "properties": { "total": 0, "page": 1, "pageSize": 20 }, "links": [{ "rel": ["self"], "href": "/queue" }], "actions": [] }
		"""
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertTrue(page.articles.isEmpty)
		XCTAssertNil(page.nextHref)
	}

	func testCollectionWarningSurfaced() throws {
		let json = """
		{ "class": ["collection", "articles"], "properties": { "total": 0, "page": 1, "pageSize": 20, "warning": { "code": "not-saveable", "message": "Cannot save that link." } }, "links": [], "actions": [] }
		"""
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.warning?.code, "not-saveable")
		XCTAssertEqual(page.warning?.message, "Cannot save that link.")
	}

	func testCollectionWarningWithoutACodeStillSurfacesItsMessage() throws {
		// `code` is optional: the client renders only the message, so a warning whose
		// classifier the client doesn't read — or a server that drops the code — still
		// surfaces the warning text rather than swallowing it.
		let json = """
		{ "class": ["collection", "articles"], "properties": { "total": 0, "page": 1, "pageSize": 20, "warning": { "message": "Cannot save that link." } }, "links": [], "actions": [] }
		"""
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertNil(page.warning?.code, "a code-less warning still decodes")
		XCTAssertEqual(page.warning?.message, "Cannot save that link.")
	}

	func testMalformedCollectionWarningDegradesToNoBannerWithoutBlankingThePage() throws {
		// The warning is a non-fatal channel: an evolved or malformed warning — here one
		// that dropped its required `message` — must degrade to no banner, never fail
		// the whole collection decode and blank the list.
		let json = """
		{ "class": ["collection", "articles"],
			"properties": { "total": 1, "page": 1, "pageSize": 20, "warning": { "code": "not-saveable" } },
			"entities": [\(Fixtures.article(id: "a1"))],
			"links": [], "actions": [] }
		"""
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertNil(page.warning, "a warning missing its required message degrades to no banner")
		XCTAssertEqual(page.articles.map(\.id), ["a1"], "and the rest of the collection still decodes")
	}

	func testDecodesACollectionHintWithItsLink() throws {
		let json = """
		{ "class": ["collection", "articles"], "properties": { "total": 0, "page": 1, "pageSize": 20, "hint": { "text": "Older saves stay elsewhere.", "link": { "label": "Open on the web", "href": "/queue" } } }, "links": [], "actions": [] }
		"""
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(
			page.hint,
			CollectionHint(text: "Older saves stay elsewhere.", link: CollectionHintLink(label: "Open on the web", href: "/queue"))
		)
	}

	func testDropsAHintThatHasNoLinkAndStillDecodesTheCollection() throws {
		let json = """
		{ "class": ["collection", "articles"],
			"properties": { "total": 1, "page": 1, "pageSize": 20, "hint": { "text": "Older saves stay elsewhere." } },
			"entities": [\(Fixtures.article(id: "a1"))],
			"links": [], "actions": [] }
		"""
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertNil(page.hint, "a hint without its link is no hint")
		XCTAssertEqual(page.articles.map(\.id), ["a1"], "and the rest of the collection still decodes")
	}

	func testDecodesACollectionThatCarriesNoHint() throws {
		let json = """
		{ "class": ["collection", "articles"], "properties": { "total": 0, "page": 1, "pageSize": 20 }, "links": [], "actions": [] }
		"""
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertNil(page.hint)
	}

	func testCollectionNoticeMessagesKeepOnlyTheRenderableOnes() throws {
		// The server may attach generic notices to the collection (e.g. the Share
		// Extension's "don't close this" caption). The client surfaces only the ones
		// it can render — a message in a media type it doesn't understand is dropped
		// rather than shown as raw text, so the caller renders whatever survives.
		let renderable = "{ \"type\": \"warning\", \"content\": { \"type\": \"text/html\", \"body\": \"Don't close this — it's still saving.\" } }"
		let nonRenderable = "{ \"type\": \"warning\", \"content\": { \"type\": \"text/plain\", \"body\": \"a media type this client can't present\" } }"
		let json = Fixtures.collection(
			entitiesJSON: [Fixtures.article()],
			messagesJSON: "\(renderable), \(nonRenderable)"
		)
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(
			page.noticeMessages.map(\.content.body), ["Don't close this — it's still saving."],
			"only the text/html message is kept; the non-renderable one is dropped"
		)
	}

	func testCollectionWithoutMessagesExposesNoNotices() throws {
		let page = ReadlistPage(collection: try decodeCollection(Fixtures.collection(entitiesJSON: [Fixtures.article()])))
		XCTAssertTrue(page.noticeMessages.isEmpty, "a collection that carries no messages surfaces no notices")
	}

	func testCollectionDropsAMalformedNoticeMessageButKeepsTheValidOneAndThePage() throws {
		// A message missing its required `content` is dropped per-element rather than
		// failing the whole collection decode — the messages channel is non-fatal, like
		// actions/links/entities above. The valid notice and the rest of the page still
		// decode, so one evolving/malformed notice can never blank the readlist.
		let malformed = "{ \"type\": \"warning\" }"
		let valid = "{ \"type\": \"warning\", \"content\": { \"type\": \"text/html\", \"body\": \"Don't close this — it's still saving.\" } }"
		let json = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1")],
			messagesJSON: "\(malformed), \(valid)"
		)
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(
			page.noticeMessages.map(\.content.body), ["Don't close this — it's still saving."],
			"the malformed message is dropped; the valid notice still surfaces"
		)
		XCTAssertEqual(page.articles.map(\.id), ["a1"], "and the rest of the collection still decodes")
	}

	func testCollectionTabsDecodeLabelRelAndHrefWithTheCurrentOneMarked() throws {
		let json = Fixtures.collection(entitiesJSON: [Fixtures.article()], tabsJSON: Fixtures.tabs(current: "unread"))
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.tabs.map(\.label), ["To Read", "Read"], "labels are the server's, in wire order")
		XCTAssertEqual(page.tabs.map(\.href), ["/queue?status=unread", "/queue?status=read"])
		XCTAssertEqual(page.tabs.map(\.isCurrent), [true, false])
		XCTAssertEqual(page.tabs.map(\.id), page.tabs.map(\.href), "a tab's identity is its href — the value a selection control's tag must equal")
		XCTAssertEqual(page.currentTabHref, "/queue?status=unread", "the current tab is the one whose rel is current")
	}

	func testCurrentTabHrefFollowsWhicheverTabTheServerMarksCurrent() throws {
		let json = Fixtures.collection(entitiesJSON: [Fixtures.article()], tabsJSON: Fixtures.tabs(current: "read"))
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.currentTabHref, "/queue?status=read")
	}

	func testCollectionDropsAMalformedTabButKeepsTheValidOne() throws {
		let hrefless = "{ \"label\": \"To Read\", \"rel\": \"tab\" }"
		let valid = "{ \"label\": \"Read\", \"rel\": \"current\", \"href\": \"/queue?status=read\" }"
		let json = Fixtures.collection(entitiesJSON: [Fixtures.article(id: "a1")], tabsJSON: "\(hrefless), \(valid)")
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.tabs.map(\.label), ["Read"], "the hrefless tab is dropped; the valid one survives")
		XCTAssertEqual(page.currentTabHref, "/queue?status=read")
		XCTAssertEqual(page.articles.map(\.id), ["a1"], "and the rest of the collection still decodes")
	}

	func testCollectionWithoutTabsExposesNoneAndNoCurrentTab() throws {
		let page = ReadlistPage(collection: try decodeCollection(Fixtures.collection(entitiesJSON: [Fixtures.article()])))
		XCTAssertEqual(page.tabs, [], "a server that advertises no tabs yields an empty set, not a failed decode")
		XCTAssertNil(page.currentTabHref)
	}

	func testCurrentTabHrefIsNilWhenNoTabIsCurrent() throws {
		let none = """
		{ "label": "To Read", "rel": "tab", "href": "/queue?status=unread" },
		{ "label": "Read", "rel": "tab", "href": "/queue?status=read" }
		"""
		let page = ReadlistPage(collection: try decodeCollection(Fixtures.collection(entitiesJSON: [], tabsJSON: none)))
		XCTAssertEqual(page.tabs.map(\.isCurrent), [false, false])
		XCTAssertNil(page.currentTabHref)
	}

	func testCollectionReadlistsDecodeLabelRelAndHrefWithTheCurrentOneMarked() throws {
		let json = Fixtures.collection(
			entitiesJSON: [Fixtures.article()],
			readlistsJSON: Fixtures.readlists(current: "/queue?queue=work")
		)
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.readlists.map(\.label), ["All", "Work"], "labels are the server's, in wire order")
		XCTAssertEqual(page.readlists.map(\.href), ["/queue", "/queue?queue=work"])
		XCTAssertEqual(page.readlists.map(\.isCurrent), [false, true], "only the entry whose rel is current is marked")
		XCTAssertEqual(
			page.readlists.map(\.id), page.readlists.map(\.href),
			"a readlist's identity is its href — the value a selection control's tag must equal"
		)
		XCTAssertEqual(page.currentReadlistHref, "/queue?queue=work", "the addressed readlist is the one rel'd current")
	}

	func testCollectionDropsAMalformedReadlistButKeepsTheValidOne() throws {
		let hrefless = "{ \"label\": \"All\", \"rel\": \"readlist\" }"
		let valid = "{ \"label\": \"Work\", \"rel\": \"current\", \"href\": \"/queue?queue=work\" }"
		let json = Fixtures.collection(
			entitiesJSON: [Fixtures.article(id: "a1")],
			readlistsJSON: "\(hrefless), \(valid)"
		)
		let page = ReadlistPage(collection: try decodeCollection(json))
		XCTAssertEqual(page.readlists.map(\.label), ["Work"], "the hrefless readlist is dropped; the valid one survives")
		XCTAssertEqual(page.currentReadlistHref, "/queue?queue=work")
		XCTAssertEqual(page.articles.map(\.id), ["a1"], "and the rest of the collection still decodes")
	}

	func testCollectionWithoutReadlistsExposesNoneAndNoCurrentReadlist() throws {
		let page = ReadlistPage(collection: try decodeCollection(Fixtures.collection(entitiesJSON: [Fixtures.article()])))
		XCTAssertEqual(
			page.readlists, [],
			"a server that advertises no readlists yields an empty set, not a failed decode"
		)
		XCTAssertNil(page.currentReadlistHref)
	}

	func testSirenDateParsesWithAndWithoutFractionalSeconds() throws {
		let base = SirenDecodingTests.utc(2026, 5, 30, 10, 0, 0)
		XCTAssertEqual(try XCTUnwrap(SirenDate.parse("2026-05-30T10:00:00Z")), base)
		let fractional = try XCTUnwrap(SirenDate.parse("2026-05-30T10:00:00.123Z"))
		XCTAssertEqual(fractional.timeIntervalSince(base), 0.123, accuracy: 0.0005,
			"the fractional variant is 123 ms after the whole-second instant")
		XCTAssertNil(SirenDate.parse("not-a-date"))
		XCTAssertNil(SirenDate.parse(""))
	}

	func testSirenErrorDecodesItsProperties() throws {
		let json = Fixtures.sirenError(code: "invalid-save-content", message: "Bad")
		let error = try JSONDecoder().decode(SirenError.self, from: Data(json.utf8))
		XCTAssertEqual(error.properties.code, "invalid-save-content")
		XCTAssertEqual(error.properties.message, "Bad")
	}

	private func decodeArticle(processingJSON: String? = nil, messagesJSON: String? = nil) throws -> Article {
		let entity = try decodeEntity(Fixtures.article(processingJSON: processingJSON, messagesJSON: messagesJSON))
		return try XCTUnwrap(Article(entity: entity))
	}

	func testProcessingDecodesItsLabelEstimateAndRefresh() throws {
		let article = try decodeArticle(processingJSON: Fixtures.processing(
			label: "Preparing your book…",
			estimateJSON: #"{ "kind": "counting", "seconds": 121 }"#,
			href: "/queue/a1/card?poll=2&status=unread",
			afterSeconds: 3
		))

		XCTAssertEqual(article.processing, ArticleProcessing(
			label: "Preparing your book…",
			estimate: .counting(seconds: 121),
			refreshHref: "/queue/a1/card?poll=2&status=unread",
			refreshAfterSeconds: 3
		))
		XCTAssertEqual(article.refreshHref, "/queue/a1/card?poll=2&status=unread")
	}

	func testProcessingDecodesEveryEstimateKind() throws {
		let quiet = try decodeArticle(processingJSON: Fixtures.processing(
			estimateJSON: #"{ "kind": "quiet", "revealInSeconds": 5, "seconds": 150 }"#
		))
		let almostThere = try decodeArticle(processingJSON: Fixtures.processing(estimateJSON: #"{ "kind": "almost-there" }"#))

		XCTAssertEqual(quiet.processing?.estimate, .quiet(revealInSeconds: 5, seconds: 150))
		XCTAssertEqual(almostThere.processing?.estimate, .almostThere)
	}

	func testAnUnknownOrMalformedEstimateKeepsProcessingWithoutAnEstimate() throws {
		let unknown = try decodeArticle(processingJSON: Fixtures.processing(estimateJSON: #"{ "kind": "a-new-kind" }"#))
		let malformed = try decodeArticle(processingJSON: Fixtures.processing(estimateJSON: #"{ "kind": "counting" }"#))
		let absent = try decodeArticle(processingJSON: Fixtures.processing())

		for article in [unknown, malformed, absent] {
			XCTAssertEqual(article.processing?.label, "Processing")
			XCTAssertNil(article.processing?.estimate)
		}
	}

	func testProcessingWithoutARefreshIsNotProcessing() throws {
		let article = try decodeArticle(processingJSON: #"{ "label": "Processing" }"#)

		XCTAssertNil(article.processing)
		XCTAssertNil(article.refreshHref)
	}

	func testAMalformedProcessingNeverFailsTheEntity() throws {
		let notAnObject = try decodeArticle(processingJSON: #""Processing""#)
		let noLabel = try decodeArticle(processingJSON: #"{ "refresh": { "href": "/x", "afterSeconds": 3 } }"#)
		let noCadence = try decodeArticle(processingJSON: #"{ "label": "Processing", "refresh": { "href": "/x" } }"#)

		for article in [notAnObject, noLabel, noCadence] {
			XCTAssertEqual(article.id, "a1")
			XCTAssertNil(article.processing)
		}
	}

	func testAnArticleWithoutProcessingIsANormalRow() throws {
		XCTAssertNil(try decodeArticle().processing)
	}

	func testAWarningOrErrorMessageBecomesAPlainTextNotice() throws {
		let warning = try decodeArticle(messagesJSON: Fixtures.message(type: "warning", body: "<p>Taking &amp; waiting</p>"))
		let error = try decodeArticle(messagesJSON: Fixtures.message(type: "error", body: "Upload failed"))

		XCTAssertEqual(warning.notice, "Taking & waiting")
		XCTAssertEqual(error.notice, "Upload failed")
	}

	func testANoticeIsTheFirstQualifyingMessage() throws {
		let article = try decodeArticle(messagesJSON: [
			Fixtures.message(type: "success", body: "Article saved"),
			Fixtures.message(type: "warning", body: "First"),
			Fixtures.message(type: "error", body: "Second"),
		].joined(separator: ","))

		XCTAssertEqual(article.notice, "First")
	}

	func testAMessageOfAnotherMediaTypeOrWireTypeIsNotANotice() throws {
		let otherMedia = try decodeArticle(messagesJSON: Fixtures.message(type: "warning", mediaType: "text/plain", body: "No"))
		let otherType = try decodeArticle(messagesJSON: Fixtures.message(type: "success", body: "Article saved"))

		XCTAssertNil(otherMedia.notice)
		XCTAssertNil(otherType.notice)
		XCTAssertNil(try decodeArticle().notice)
	}

	func testATopLevelArticleEntityDecodesToTheSameArticleAsItsCollectionItem() throws {
		let processing = Fixtures.processing(estimateJSON: #"{ "kind": "almost-there" }"#)
		let item = try decodeArticle(processingJSON: processing)
		let polled = try XCTUnwrap(Article(entity: try decodeEntity(Fixtures.polledArticle(processingJSON: processing))))

		XCTAssertEqual(polled, item)
	}

	private func cardArticle(properties: String, links: String = "[]") throws -> Article {
		let json = """
		{ "properties": { "id": "a1", "url": "https://example.com/post"\(properties) }, "links": \(links) }
		"""
		return try XCTUnwrap(Article(entity: try decodeEntity(json)))
	}

	func testACardsKindLabelSuggestionAndNewsletterSenderDecode() throws {
		let via = #""via": { "label": "via TLDR", "sender": { "name": "TLDR", "address": "dan@tldr.tech" } }"#
		let article = try cardArticle(properties: #", "kindLabel": "Book · 12 chapters", "suggestion": "Added by Readplace", "# + via)

		XCTAssertEqual(article.kindLabel, "Book · 12 chapters")
		XCTAssertEqual(article.suggestion, "Added by Readplace")
		XCTAssertEqual(article.via, ArticleVia(label: "via TLDR", sender: ArticleSender(name: "TLDR", address: "dan@tldr.tech")))
	}

	func testAMalformedSenderDropsTheDisclosureAloneAndKeepsTheViaLabel() throws {
		let article = try cardArticle(properties: #", "via": { "label": "via TLDR", "sender": { "name": 7 } }"#)

		XCTAssertEqual(article.via, ArticleVia(label: "via TLDR", sender: nil))
	}

	func testAMalformedCardCueLeavesTheRestOfTheRowIntact() throws {
		let article = try cardArticle(properties: #", "title": "Kept", "via": "nope", "kindLabel": 3, "suggestion": """#)

		XCTAssertEqual(article.title, "Kept")
		XCTAssertNil(article.via)
		XCTAssertNil(article.kindLabel)
		XCTAssertNil(article.suggestion)
	}

	func testALegacyEntityWithNoneOfTheCardFieldsStillDecodes() throws {
		let article = try cardArticle(properties: "")

		XCTAssertNil(article.via)
		XCTAssertNil(article.originalURL)
		XCTAssertNil(article.uploadAgainLink)
		XCTAssertNil(article.sourceEmailLink)
	}

	func testOnlyAWebOriginalIsKeptSoAnotherSchemeNeverReachesTheBrowser() throws {
		func original(_ href: String) throws -> URL? {
			try cardArticle(properties: "", links: #"[{ "rel": ["original"], "href": "\#(href)", "type": "text/html" }]"#).originalURL
		}

		XCTAssertEqual(try original("https://example.com/post")?.absoluteString, "https://example.com/post")
		XCTAssertNil(try original("javascript:alert(1)"))
		XCTAssertNil(try original("/queue/a1/view"))
	}

	func testTheUploadAgainLinkIsKeptForTheRecoveryControl() throws {
		let article = try cardArticle(properties: "", links: #"[{ "rel": ["upload-again"], "href": "/upload", "type": "text/html" }]"#)

		XCTAssertEqual(article.uploadAgainLink, SirenLink(rel: ["upload-again"], href: "/upload", title: nil))
	}

	func testTheSourceEmailLinkIsKeptForTheViaLineAndNeverBecomesARowControl() throws {
		let article = try cardArticle(
			properties: #", "via": { "label": "From letters@coastal.example" }"#,
			links: #"[{ "rel": ["source-email"], "type": "text/html" }, { "rel": ["source-email"], "href": "/inbox/e1?utm_source=app-card", "type": "text/html" }]"#
		)

		XCTAssertEqual(article.sourceEmailLink, SirenLink(rel: ["source-email"], href: "/inbox/e1?utm_source=app-card", title: nil))
		XCTAssertTrue(article.rowControls.isEmpty, "the server leaves the link untitled so it is no swipe control")
	}

	func testASourceEmailLinkWithNoHrefIsNotKept() throws {
		let article = try cardArticle(properties: "", links: #"[{ "rel": ["source-email"], "type": "text/html" }]"#)

		XCTAssertNil(article.sourceEmailLink)
	}
}

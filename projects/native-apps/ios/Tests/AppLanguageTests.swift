import XCTest
@testable import Readplace

final class AppLanguageTests: XCTestCase {
	func testTheCodeIsTheLanguageTheBundleChose() {
		XCTAssertEqual(AppLanguage.code, Bundle.main.preferredLocalizations.first)
	}

	func testAPageRequestKeepsItsURLAndAsksForThatLanguage() throws {
		let url = try XCTUnwrap(URL(string: "https://readplace.com/privacy?platform=ios"))

		let request = AppLanguage.page(url)

		XCTAssertEqual(request.url, url)
		XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Language"), AppLanguage.code)
	}
}

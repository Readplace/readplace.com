import XCTest
@testable import Readplace

final class AppLanguageTests: XCTestCase {
	func testTheCodeIsTheLocalizationTheBundleChose() {
		XCTAssertEqual(AppLanguage.code, Bundle.main.preferredLocalizations.first)
	}

	func testAPageRequestKeepsTheURLAndNamesTheLanguage() throws {
		let url = try XCTUnwrap(URL(string: "https://example.com/changelog?from=app"))

		let request = AppLanguage.page(url)

		XCTAssertEqual(request.url, url)
		XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Language"), AppLanguage.code)
	}
}

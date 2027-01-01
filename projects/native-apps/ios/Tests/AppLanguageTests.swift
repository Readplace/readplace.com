import XCTest
@testable import Readplace

final class AppLanguageTests: XCTestCase {
	func testTheCodeIsTheLocalizationTheBundleChose() {
		XCTAssertEqual(AppLanguage.code, Bundle.main.preferredLocalizations.first)
	}

	func testAPageRequestKeepsItsAddressAndNamesTheLanguage() throws {
		let url = try XCTUnwrap(URL(string: "https://example.com/account?platform=ios"))

		let request = AppLanguage.page(url)

		XCTAssertEqual(request.url, url)
		XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Language"), AppLanguage.code)
	}
}

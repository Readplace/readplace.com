import XCTest
@testable import Readplace

final class AppLanguageTests: XCTestCase {
	func testTheAppAsksForTheLanguageItsBundleChose() {
		XCTAssertEqual(AppLanguage.code, Bundle.main.preferredLocalizations.first)
	}

	func testAPageLoadKeepsItsAddressAndAsksForTheAppsLanguage() {
		let url = URL(string: "https://readplace.com/account?platform=ios")!

		let request = AppLanguage.page(url)

		XCTAssertEqual(request.url, url)
		XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Language"), AppLanguage.code)
	}
}

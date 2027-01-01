import XCTest
@testable import Readplace

final class CatalogTextTests: XCTestCase {
	private static let fullyTranslated: [String] = []

	private func table(_ localization: String, of bundle: Bundle) throws -> [String: String] {
		let localized = try XCTUnwrap(CatalogLookup.localization(localization, of: bundle))
		let url = try XCTUnwrap(localized.url(forResource: "Localizable", withExtension: "strings"))
		return try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String])
	}

	private func slots(_ value: String) throws -> Set<String> {
		let pattern = try NSRegularExpression(pattern: "%[0-9]+\\$@|%%")
		let matches = pattern.matches(in: value, range: NSRange(value.startIndex..., in: value))
		return Set(matches.compactMap { Range($0.range, in: value).map { String(value[$0]) } })
	}

	func testEveryFullTranslationHoldsEveryKeyWithTheSlotsOfTheEnglishValue() throws {
		let plugIns = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
		let extensionBundle = try XCTUnwrap(Bundle(url: plugIns.appendingPathComponent("ShareExtension.appex")))
		let declared = Set(CatalogText.allCases.map(\.rawValue) + CatalogFormat.allCases.map(\.rawValue))
		for code in Self.fullyTranslated {
			for bundle in [Bundle.main, extensionBundle] {
				let english = try table("en", of: bundle)
				let translated = try table(code, of: bundle)
				XCTAssertEqual(Set(translated.keys), declared, code)
				for (key, value) in translated {
					XCTAssertEqual(try slots(value), try slots(XCTUnwrap(english[key])), "\(code) \(key)")
				}
			}
		}
	}

	func testEveryTextCaseResolvesToItsCatalogValue() {
		for entry in CatalogText.allCases {
			XCTAssertNotEqual(entry.text, entry.rawValue)
			XCTAssertFalse(entry.text.contains("$@"), entry.rawValue)
		}
	}

	func testTheBundledCatalogHoldsExactlyTheEnumKeys() throws {
		let url = try XCTUnwrap(Bundle.main.url(forResource: "Localizable", withExtension: "strings", subdirectory: nil, localization: "en"))
		let table = try XCTUnwrap(NSDictionary(contentsOf: url))
		let bundled = Set(table.allKeys.compactMap { $0 as? String })
		let declared = Set(CatalogText.allCases.map(\.rawValue) + CatalogFormat.allCases.map(\.rawValue))
		XCTAssertEqual(bundled, declared)
	}

	func testTheShareExtensionBundlesTheCatalog() throws {
		let plugIns = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
		let extensionBundle = try XCTUnwrap(Bundle(url: plugIns.appendingPathComponent("ShareExtension.appex")))
		XCTAssertEqual(try XCTUnwrap(CatalogLookup.localization("en", of: extensionBundle)).localizedString(forKey: "shareSheet.saving", value: nil, table: nil), "Saving…")
		XCTAssertEqual(try XCTUnwrap(CatalogLookup.localization("en-AU", of: extensionBundle)).localizedString(forKey: "errors.auth.missingCode", value: nil, table: nil), "No authorisation code was returned.")
	}

	func testEachSlottedSentenceFillsItsSlots() {
		XCTAssertEqual(CatalogFormat.articleRowEstimateRemaining(seconds: 145), "~145 s left")
		XCTAssertEqual(CatalogFormat.offlineDownloadProgress(completed: 312, total: 1296), "Downloading 312 of 1296 for offline reading")
		XCTAssertEqual(CatalogFormat.offlineDownloadResumable(completed: 312, total: 1296), "312 of 1296 downloaded for offline reading")
		XCTAssertEqual(CatalogFormat.offlineDownloadPartialFailure(failed: 3, total: 1296), "3 of 1296 articles couldn't be downloaded for offline reading")
		XCTAssertEqual(CatalogFormat.listenNoVoice(language: "Icelandic"), "No Icelandic voice on this device. Add one in its settings, then try again.")
		XCTAssertEqual(CatalogFormat.readingListHomeReadlistSet(label: "Hand Picked"), "Hand Picked is now your home readlist.")
		let authorization = Bundle.main.preferredLocalizations.first == "en-AU" ? "Authorisation" : "Authorization"
		XCTAssertEqual(CatalogFormat.errorsAuthDenied(reason: "access_denied"), "\(authorization) was denied (access_denied).")
		XCTAssertEqual(CatalogFormat.shareDropExplanation(label: "All"), "Articles always drop on All. Reading one marks as read in all readlists.")
		XCTAssertEqual(CatalogFormat.shareDropExplanation(label: "100% reads"), "Articles always drop on 100% reads. Reading one marks as read in all readlists.")
		XCTAssertEqual(CatalogFormat.shareSheetStorageUnavailable(status: -25308), "Couldn't read your saved sign-in (Keychain error -25308). Reopen Readplace, then try sharing again.")
		XCTAssertEqual(CatalogFormat.mediaUploadUploadingTitle(fileName: "Middlemarch.epub"), "Uploading Middlemarch.epub")
		XCTAssertEqual(CatalogFormat.mediaUploadUploadingPercent(percentage: 42), "42% complete")
		XCTAssertEqual(CatalogFormat.mediaUploadUploadingSizes(sent: "4.2 MB", total: "10 MB"), "4.2 MB of 10 MB")
		XCTAssertEqual(CatalogFormat.mediaUploadFailedTitle(fileName: "100% true.mp3"), "Couldn't upload 100% true.mp3")
		XCTAssertEqual(CatalogFormat.mediaUploadFailureTooLarge(limit: "200 MB"), "That file is too large. The limit is 200 MB.")
		XCTAssertEqual(CatalogFormat.errorsApiServerPlain(status: 500), "Server error 500.")
		XCTAssertEqual(CatalogFormat.errorsApiServerWithCode(status: 500, code: "rate_limited"), "Server error 500 (rate_limited).")
		XCTAssertEqual(CatalogFormat.errorsOauthTokenExchangeFailed(status: 503), "Token exchange failed (HTTP 503).")
	}

	func testAustralianEnglishOverridesOnlyTheAuthorisationSentences() throws {
		let australian = try XCTUnwrap(CatalogLookup.localization("en-AU", of: .main))
		XCTAssertEqual(String(format: CatalogLookup.string(forKey: CatalogFormat.errorsAuthDenied.rawValue, in: australian), "access_denied"), "Authorisation was denied (access_denied).")
		XCTAssertEqual(CatalogLookup.string(forKey: CatalogText.errorsAuthMissingCode.rawValue, in: australian), "No authorisation code was returned.")
		XCTAssertEqual(CatalogLookup.string(forKey: CatalogText.shareSheetSaving.rawValue, in: australian), "Saving…")
	}

	func testEnglishKeepsTheAmericanAuthorizationSentences() throws {
		let english = try XCTUnwrap(CatalogLookup.english)
		XCTAssertEqual(String(format: CatalogLookup.string(forKey: CatalogFormat.errorsAuthDenied.rawValue, in: english), "access_denied"), "Authorization was denied (access_denied).")
		XCTAssertEqual(CatalogLookup.string(forKey: CatalogText.errorsAuthMissingCode.rawValue, in: english), "No authorization code was returned.")
	}

	func testABundleWithoutTheLocalizationHasNoLookup() {
		XCTAssertNil(CatalogLookup.localization("zz", of: .main))
	}
}

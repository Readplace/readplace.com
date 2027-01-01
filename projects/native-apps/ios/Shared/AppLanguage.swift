import Foundation

enum AppLanguage {
	static let header = "Accept-Language"
	static var code: String { Bundle.main.preferredLocalizations[0] }
	static func page(_ url: URL) -> URLRequest {
		var request = URLRequest(url: url)
		request.setValue(code, forHTTPHeaderField: header)
		return request
	}
}

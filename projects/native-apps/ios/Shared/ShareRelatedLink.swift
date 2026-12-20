import Foundation

/// The share extension can open an authenticated page only at the server
/// it saved to. The server chooses the destination and supplies its title.
struct ShareRelatedLink: Equatable {
	let title: String
	let url: URL
	let session: SirenAction?

	private static func accepts(_ target: URL, from origin: URL) -> Bool {
		target.user == nil && target.password == nil && target.scheme == origin.scheme
			&& target.host == origin.host && target.port == origin.port
	}

	func permitsNavigation(to target: URL) -> Bool {
		Self.accepts(target, from: url)
	}

	static func first(in links: [SirenLink], baseURL: String, session: SirenAction?) -> Self? {
		guard let origin = URL(string: baseURL) else { return nil }
		if let session {
			guard let href = session.href, let mint = Href.resolve(href, baseURL: baseURL),
				accepts(mint, from: origin) else { return nil }
		}
		for link in links where link.rel.contains("related") {
			guard let title = link.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty,
				let href = link.href, !href.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
				!href.hasPrefix("//"), let url = Href.resolve(href, baseURL: baseURL),
				accepts(url, from: origin) else { continue }
			return Self(title: title, url: url, session: session)
		}
		return nil
	}
}

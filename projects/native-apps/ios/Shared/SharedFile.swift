import Foundation

struct SharedFile {
	static let typeIdentifiers = [
		"org.idpf.epub-container", "public.mp3", "com.apple.m4a-audio", "public.mpeg-4",
	]

	let provider: NSItemProvider
	let typeIdentifier: String

	init?(_ provider: NSItemProvider) {
		guard let typeIdentifier = provider.registeredTypeIdentifiers.first(where: Self.typeIdentifiers.contains) else { return nil }
		self.provider = provider
		self.typeIdentifier = typeIdentifier
	}
}

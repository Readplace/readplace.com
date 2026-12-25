import Darwin
import Foundation

struct SharedFileLock {
	private static let processLock = NSRecursiveLock()
	let url: () throws -> URL?
	let unavailable: Error

	func withLock<T>(_ work: () throws -> T) throws -> T {
		Self.processLock.lock()
		defer { Self.processLock.unlock() }
		guard let url = try url() else { return try work() }
		let descriptor = open(url.path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
		guard descriptor >= 0 else { throw unavailable }
		defer { close(descriptor) }
		guard flock(descriptor, LOCK_EX) == 0 else { throw unavailable }
		defer { flock(descriptor, LOCK_UN) }
		return try work()
	}
}

package com.readplace.android.core.media

import java.io.InputStream

/** What a provider says about a shared file. Every value is null when it did not say. */
data class SharedFileFacts(val displayName: String?, val mimeType: String?, val byteLength: Long?)

/** Reads a shared `content:` file through its URI, never copying it first. */
interface SharedFileReader {
	fun facts(uri: String): SharedFileFacts

	/** The provider's size, or the length of its file descriptor, or null. */
	fun byteLength(uri: String): Long?

	/** Throws `FileNotFoundException` or `SecurityException` when the file is gone
	 * or access to it ended. */
	fun open(uri: String): InputStream

	/** A recording's length in seconds, or null when it cannot be read. */
	fun durationSeconds(uri: String): Double?
}

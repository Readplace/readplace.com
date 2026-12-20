package com.readplace.android.core.media

import java.io.InputStream

data class SharedFileFacts(val displayName: String?, val mimeType: String?, val byteLength: Long?)

interface SharedFileReader {
	fun facts(uri: String): SharedFileFacts

	fun byteLength(uri: String): Long?

	fun open(uri: String): InputStream

	fun durationSeconds(uri: String): Double?
}

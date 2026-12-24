package com.readplace.android.share

import com.readplace.android.core.media.MediaFileCheck

data class SharedMediaFile(
	val uri: String,
	val name: String,
	val byteLength: Long?,
) {
	companion object {
		val MEDIA_TYPES: Set<String> = setOf(
			"application/epub+zip",
			"audio/mpeg",
			"audio/mp3",
			"audio/mp4",
			"audio/x-m4a",
			"audio/m4a",
			"audio/mp4a-latm",
			"audio/x-m4b",
			"audio/m4b",
			"video/mp4",
			"video/x-m4v",
		)

		private val MEDIA_EXTENSIONS = setOf(".epub", ".mp3", ".m4a", ".m4b", ".mp4", ".m4v")

		private val EXTENSION_FOR_TYPE = mapOf(
			"application/epub+zip" to ".epub",
			"audio/mp4" to ".m4a",
			"audio/x-m4a" to ".m4a",
			"audio/m4a" to ".m4a",
			"audio/x-m4b" to ".m4b",
			"audio/m4b" to ".m4b",
			"video/mp4" to ".mp4",
			"video/x-m4v" to ".m4v",
		)

		fun of(uri: String, displayName: String?, mimeType: String?, byteLength: Long?): SharedMediaFile? {
			if (!uri.startsWith("content:", ignoreCase = true)) return null
			val type = mimeType?.lowercase()
			val baseName = displayName?.takeIf { it.isNotBlank() } ?: uri.substringAfterLast('/').ifBlank { FALLBACK_NAME }
			val extension = MediaFileCheck.extensionOf(baseName)
			val isMedia = type in MEDIA_TYPES || extension?.lowercase() in MEDIA_EXTENSIONS
			if (!isMedia) return null
			val name = if (extension == null) baseName + EXTENSION_FOR_TYPE[type].orEmpty() else baseName
			return SharedMediaFile(uri = uri, name = name, byteLength = byteLength)
		}

		private const val FALLBACK_NAME = "file"
	}
}

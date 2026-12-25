package com.readplace.android.share

import com.readplace.android.core.media.MediaFileCheck
import com.readplace.android.core.media.SharedFileFacts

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
			val file = named(uri, displayName, mimeType, byteLength)
			val isMedia = mimeType?.lowercase() in MEDIA_TYPES || MediaFileCheck.extensionOf(file.name)?.lowercase() in MEDIA_EXTENSIONS
			return file.takeIf { isMedia }
		}

		fun described(uri: String, facts: (String) -> SharedFileFacts): SharedMediaFile {
			val known = try {
				facts(uri)
			} catch (_: SecurityException) {
				null
			} catch (_: IllegalArgumentException) {
				null
			}
			return named(uri, displayName = known?.displayName, mimeType = known?.mimeType, byteLength = known?.byteLength)
		}

		private fun named(uri: String, displayName: String?, mimeType: String?, byteLength: Long?): SharedMediaFile {
			val baseName = displayName?.takeIf { it.isNotBlank() } ?: uri.substringAfterLast('/').ifBlank { FALLBACK_NAME }
			val hasExtension = MediaFileCheck.extensionOf(baseName) != null
			val name = if (hasExtension) baseName else baseName + EXTENSION_FOR_TYPE[mimeType?.lowercase()].orEmpty()
			return SharedMediaFile(uri = uri, name = name, byteLength = byteLength)
		}

		private const val FALLBACK_NAME = "file"
	}
}

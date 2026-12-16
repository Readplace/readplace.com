package com.readplace.android.share

import com.readplace.android.core.media.MediaFileCheck

/**
 * A shared stream that names a book, audio or video file. [name] always carries
 * the extension the server reads the kind from, when the type allowed one to be
 * added. [byteLength] is null when the provider did not say.
 */
data class SharedMediaFile(
	val uri: String,
	val name: String,
	val byteLength: Long?,
) {
	companion object {
		/** The types the share sheet offers Readplace for. */
		val MEDIA_TYPES: Set<String> = setOf(
			"application/epub+zip",
			"audio/mpeg",
			"audio/mp3",
			"audio/mp4",
			"audio/x-m4a",
			"audio/m4a",
			"audio/mp4a-latm",
			"video/mp4",
		)

		private val MEDIA_EXTENSIONS = setOf(".epub", ".mp3", ".m4a", ".mp4")

		/** `audio/mpeg` is left out: Android reports it for `.m4a` files too. */
		private val EXTENSION_FOR_TYPE = mapOf(
			"application/epub+zip" to ".epub",
			"audio/mp4" to ".m4a",
			"audio/x-m4a" to ".m4a",
			"audio/m4a" to ".m4a",
			"video/mp4" to ".mp4",
		)

		/** Only a `content:` stream counts: a `file:` URI from another app could name
		 * one of this app's own private files. */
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

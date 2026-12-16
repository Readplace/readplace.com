package com.readplace.android.core.media

import com.readplace.android.core.UploadEntry
import com.readplace.android.core.UploadKind
import kotlin.math.roundToLong

/** Why a file is refused before any byte is sent. */
sealed interface MediaRefusal {
	/** No served kind lists the extension. Carries every kind's description. */
	data class UnsupportedType(val descriptions: List<String>) : MediaRefusal

	/** Over the matching kind's ceiling, or over the largest when the kind is unknown. */
	data class TooLarge(val ceilingLabel: String) : MediaRefusal

	data object Empty : MediaRefusal

	/** Longer than the daily transcript allowance. Carries the served sentence. */
	data class TooLong(val allowance: String?) : MediaRefusal
}

/**
 * Checks a file against what the server's upload entry serves, so a refusal the
 * server would only give after the whole transfer is given before it starts. The
 * server checks the size only against its largest ceiling when staging, and the
 * transcript length only at confirm.
 */
object MediaFileCheck {
	fun refusal(entry: UploadEntry, fileName: String, byteLength: Long, durationSeconds: Double?): MediaRefusal? {
		if (byteLength <= 0) return MediaRefusal.Empty
		val extension = extensionOf(fileName)
		val kind = extension?.let { ext -> entry.kinds.firstOrNull { kind -> kind.extensions.any { it.equals(ext, ignoreCase = true) } } }
		if (extension != null && kind == null) return MediaRefusal.UnsupportedType(entry.kinds.map { it.description })
		val ceilingKind = kind ?: entry.kinds.maxByOrNull { it.ceilingBytes } ?: return MediaRefusal.UnsupportedType(emptyList())
		if (byteLength > ceilingKind.ceilingBytes) return MediaRefusal.TooLarge(ceilingKind.ceilingLabel)
		if (isTooLong(kind, entry.transcriptAllowanceSeconds, durationSeconds)) return MediaRefusal.TooLong(entry.transcriptAllowance)
		return null
	}

	/** The extension with its dot, as the served `accepts` lists it, or null. */
	fun extensionOf(fileName: String): String? {
		val dot = fileName.lastIndexOf('.')
		if (dot <= 0 || dot == fileName.length - 1) return null
		return fileName.substring(dot)
	}

	private fun isTooLong(kind: UploadKind?, allowanceSeconds: Long?, durationSeconds: Double?): Boolean {
		if (kind?.name == BOOK_KIND || allowanceSeconds == null || durationSeconds == null) return false
		return durationSeconds.roundToLong() > allowanceSeconds
	}

	private const val BOOK_KIND = "book"
}

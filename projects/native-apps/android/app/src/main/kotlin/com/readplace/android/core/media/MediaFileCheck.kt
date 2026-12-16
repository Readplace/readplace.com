package com.readplace.android.core.media

import com.readplace.android.core.UploadEntry
import com.readplace.android.core.UploadKind
import kotlin.math.roundToLong

sealed interface MediaRefusal {
	data class UnsupportedType(val descriptions: List<String>) : MediaRefusal

	data class TooLarge(val ceilingLabel: String) : MediaRefusal

	data object Empty : MediaRefusal

	data class TooLong(val allowance: String?) : MediaRefusal
}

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

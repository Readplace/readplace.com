package com.readplace.android.core.media

import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations

/** The words every surface shares about an upload: its size, its progress and
 * why it failed. Served text is shown as the server wrote it. */
object MediaUploadText {
	/** Binary multiples, as the server's own limit labels are, always rounded
	 * down so a size is never overstated. */
	fun size(bytes: Long, translations: Translations): String =
		when {
			bytes >= UNIT_STEP * MIB -> translations.text(TranslationKey.SIZE_GIGABYTES, tenths(bytes, GIB))
			bytes >= UNIT_STEP * KIB -> translations.text(TranslationKey.SIZE_MEGABYTES, (bytes / MIB).toString())
			else -> translations.text(TranslationKey.SIZE_KILOBYTES, (bytes / KIB).coerceAtLeast(if (bytes > 0) 1 else 0).toString())
		}

	fun percent(record: MediaUploadRecord, sentBytes: Long?): Int? {
		val total = record.byteLength?.takeIf { it > 0 } ?: return null
		return ((sentBytes ?: 0) * FULL / total).toInt().coerceIn(0, FULL)
	}

	/** "20 MB of 48 MB", or null when the file's length is unknown. */
	fun sizes(record: MediaUploadRecord, sentBytes: Long?, translations: Translations): String? {
		val total = record.byteLength ?: return null
		return translations.text(
			TranslationKey.MEDIA_UPLOAD_PROGRESS_SIZES,
			size(sentBytes ?: 0, translations),
			size(total, translations),
		)
	}

	fun reason(failure: MediaUploadFailure, detail: String?, translations: Translations): String =
		when (failure) {
			MediaUploadFailure.SERVER_REFUSED -> detail ?: translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_REFUSED_FALLBACK)
			MediaUploadFailure.SHARE_AGAIN -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_SHARE_AGAIN)
			MediaUploadFailure.SIGN_IN_AGAIN -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_SIGN_IN_AGAIN)
			MediaUploadFailure.MAY_ALREADY_BE_SAVED -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_MAY_ALREADY_BE_SAVED)
			MediaUploadFailure.UNSUPPORTED_TYPE -> withDetail(translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_UNSUPPORTED_TYPE), detail)
			MediaUploadFailure.TOO_LARGE -> detail?.let { translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_TOO_LARGE, it) }
				?: translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_REFUSED_FALLBACK)
			MediaUploadFailure.EMPTY -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_EMPTY)
			MediaUploadFailure.TOO_LONG -> withDetail(translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_TOO_LONG), detail)
			MediaUploadFailure.NO_UPLOAD_LINK -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_NO_UPLOAD_LINK)
			MediaUploadFailure.FILE_UNREADABLE -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_FILE_UNREADABLE)
		}

	private fun withDetail(sentence: String, detail: String?): String =
		if (detail.isNullOrEmpty()) sentence else "$sentence\n$detail"

	private fun tenths(bytes: Long, unit: Long): String {
		val tenths = bytes * TEN / unit
		return if (tenths % TEN == 0L) "${tenths / TEN}" else "${tenths / TEN}.${tenths % TEN}"
	}

	private const val KIB = 1024L
	private const val MIB = KIB * 1024
	private const val GIB = MIB * 1024
	private const val UNIT_STEP = 1000
	private const val TEN = 10
	private const val FULL = 100
}

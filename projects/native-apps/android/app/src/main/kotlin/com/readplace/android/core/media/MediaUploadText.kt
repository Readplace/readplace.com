package com.readplace.android.core.media

import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations

object MediaUploadText {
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

	fun sizes(record: MediaUploadRecord, sentBytes: Long?, translations: Translations): String? {
		val total = record.byteLength ?: return null
		return translations.text(
			TranslationKey.MEDIA_UPLOAD_PROGRESS_SIZES,
			size(sentBytes ?: 0, translations),
			size(total, translations),
		)
	}

	fun reason(failure: MediaUploadFailure, detail: String?, translations: Translations): String {
		val served = servedLines(failure, detail)
		val sentence = sentence(failure, detail, translations)
		return if (served == null) sentence else "$sentence\n$served"
	}

	fun sentence(failure: MediaUploadFailure, detail: String?, translations: Translations): String =
		when (failure) {
			MediaUploadFailure.SERVER_REFUSED -> detail ?: translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_REFUSED_FALLBACK)
			MediaUploadFailure.SHARE_AGAIN -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_SHARE_AGAIN)
			MediaUploadFailure.SIGN_IN_AGAIN -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_SIGN_IN_AGAIN)
			MediaUploadFailure.MAY_ALREADY_BE_SAVED -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_MAY_ALREADY_BE_SAVED)
			MediaUploadFailure.UNSUPPORTED_TYPE -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_UNSUPPORTED_TYPE)
			MediaUploadFailure.TOO_LARGE -> detail?.let { translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_TOO_LARGE, it) }
				?: translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_REFUSED_FALLBACK)
			MediaUploadFailure.EMPTY -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_EMPTY)
			MediaUploadFailure.TOO_LONG -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_TOO_LONG)
			MediaUploadFailure.NO_UPLOAD_LINK -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_NO_UPLOAD_LINK)
			MediaUploadFailure.FILE_UNREADABLE -> translations.text(TranslationKey.MEDIA_UPLOAD_FAILURE_FILE_UNREADABLE)
		}

	fun servedLines(failure: MediaUploadFailure, detail: String?): String? =
		detail?.takeIf {
			it.isNotEmpty() && (failure == MediaUploadFailure.UNSUPPORTED_TYPE || failure == MediaUploadFailure.TOO_LONG)
		}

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

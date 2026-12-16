package com.readplace.android.media

import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.media.MediaUploadFailure
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadRecord
import com.readplace.android.core.media.MediaUploadText

/** What a notification says about an upload. [percent] is null when the bar is
 * indeterminate; an ongoing notice keeps one title so it does not jump. */
data class MediaUploadNotice(
	val title: String,
	val text: String,
	val subText: String?,
	val percent: Int?,
	val ongoing: Boolean,
) {
	companion object {
		fun of(record: MediaUploadRecord, sentBytes: Long?, translations: Translations): MediaUploadNotice {
			val uploading = translations.text(TranslationKey.MEDIA_UPLOAD_NOTICE_UPLOADING_TITLE, record.fileName)
			return when (record.phase) {
				MediaUploadPhase.WAITING -> ongoing(uploading, translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_PREPARING))
				MediaUploadPhase.SENDING -> {
					val percent = MediaUploadText.percent(record, sentBytes)
					MediaUploadNotice(
						title = uploading,
						text = percent?.let { translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_PERCENT, it.toString()) }
							?: translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_PREPARING),
						subText = MediaUploadText.sizes(record, sentBytes, translations),
						percent = percent,
						ongoing = true,
					)
				}
				MediaUploadPhase.CONFIRMING -> ongoing(uploading, translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_SAVING))
				MediaUploadPhase.DONE -> MediaUploadNotice(
					title = translations.text(TranslationKey.MEDIA_UPLOAD_NOTICE_SAVED_TITLE),
					text = record.fileName,
					subText = null,
					percent = null,
					ongoing = false,
				)
				MediaUploadPhase.FAILED -> MediaUploadNotice(
					title = translations.text(TranslationKey.MEDIA_UPLOAD_NOTICE_FAILED_TITLE, record.fileName),
					text = MediaUploadText.reason(record.failure ?: MediaUploadFailure.SHARE_AGAIN, record.detail, translations),
					subText = null,
					percent = null,
					ongoing = false,
				)
			}
		}

		private fun ongoing(title: String, text: String) =
			MediaUploadNotice(title = title, text = text, subText = null, percent = null, ongoing = true)
	}
}

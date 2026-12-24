package com.readplace.android.app

import com.readplace.android.core.SirenLink
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadRecord
import com.readplace.android.core.media.MediaUploadSnapshot
import com.readplace.android.core.media.MediaUploadText

sealed interface MediaUploadLine {
	val id: MediaUploadId
	val fileName: String

	data class Running(
		override val id: MediaUploadId,
		override val fileName: String,
		val text: String,
		val fraction: Float,
		val more: String?,
	) : MediaUploadLine

	data class Saved(
		override val id: MediaUploadId,
		override val fileName: String,
		val text: String,
		val open: SirenLink?,
	) : MediaUploadLine

	data class Failed(
		override val id: MediaUploadId,
		override val fileName: String,
		val text: String,
		val canRetry: Boolean,
	) : MediaUploadLine
}

object MediaUploadStatus {
	fun lines(snapshot: MediaUploadSnapshot, translations: Translations): List<MediaUploadLine> {
		val running = snapshot.records.filterNot { it.isSettled }
		val settled = snapshot.records.filter { it.isSettled }.map { settledLine(it, translations) }
		val first = running.firstOrNull() ?: return settled
		val more = (running.size - 1).takeIf { it > 0 }?.let { translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_MORE, it.toString()) }
		return listOf(runningLine(first, snapshot.sent[first.id], more, translations)) + settled
	}

	private fun runningLine(record: MediaUploadRecord, sent: Long?, more: String?, translations: Translations): MediaUploadLine.Running {
		val percent = MediaUploadText.percent(record, sent)
		val (text, fraction) = when {
			record.phase == MediaUploadPhase.WAITING -> translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_WAITING) to 0f
			record.phase == MediaUploadPhase.CONFIRMING -> translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_SAVING) to 1f
			percent == null -> translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_PREPARING) to 0f
			else -> translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_UPLOADING, percent.toString()) to percent / PERCENT
		}
		return MediaUploadLine.Running(record.id, record.fileName, text, fraction, more)
	}

	private fun settledLine(record: MediaUploadRecord, translations: Translations): MediaUploadLine =
		if (record.phase == MediaUploadPhase.DONE) {
			MediaUploadLine.Saved(record.id, record.fileName, translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_SAVED), record.openLink)
		} else {
			val title = translations.text(TranslationKey.MEDIA_UPLOAD_NOTICE_FAILED_TITLE, record.fileName)
			val reason = MediaUploadText.reason(checkNotNull(record.failure), record.detail, translations)
			MediaUploadLine.Failed(record.id, record.fileName, "$title\n$reason", record.canRetry)
		}

	private const val PERCENT = 100f
}

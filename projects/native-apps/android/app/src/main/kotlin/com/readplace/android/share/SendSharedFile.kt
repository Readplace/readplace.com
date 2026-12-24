package com.readplace.android.share

import com.readplace.android.core.SirenLink
import com.readplace.android.core.TokenStore
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.media.MediaUploadFailure
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadPhase
import com.readplace.android.core.media.MediaUploadSnapshot
import com.readplace.android.core.media.MediaUploadStore
import com.readplace.android.core.media.MediaUploadText

sealed interface SharedFileStart {
	data class Scheduled(val id: MediaUploadId) : SharedFileStart

	data object NotLoggedIn : SharedFileStart

	data class StorageUnavailable(val reason: String) : SharedFileStart

	data object NotScheduled : SharedFileStart

	data object Gone : SharedFileStart
}

class SendSharedFile(
	private val tokens: TokenStore,
	private val store: MediaUploadStore,
	private val schedule: (MediaUploadId) -> Boolean,
	private val now: () -> Long,
) {
	fun start(file: SharedMediaFile): SharedFileStart {
		tokens.loadTokens().getOrElse { return SharedFileStart.StorageUnavailable(it.javaClass.simpleName) }
			?: return SharedFileStart.NotLoggedIn
		val record = store.create(uri = file.uri, fileName = file.name, byteLength = file.byteLength, now = now())
		if (schedule(record.id)) return SharedFileStart.Scheduled(record.id)
		store.delete(record.id)
		return SharedFileStart.NotScheduled
	}

	fun startEach(files: List<SharedMediaFile>): List<MediaUploadId> {
		if (tokens.loadTokens().getOrNull() == null) return emptyList()
		return files.map { file ->
			val record = store.create(uri = file.uri, fileName = file.name, byteLength = file.byteLength, now = now())
			if (!schedule(record.id)) {
				store.update(record.id) { it.copy(phase = MediaUploadPhase.FAILED, failure = MediaUploadFailure.SHARE_AGAIN) }
			}
			record.id
		}
	}

	fun reattach(id: MediaUploadId): SharedFileStart =
		if (store.get(id) == null) SharedFileStart.Gone else SharedFileStart.Scheduled(id)
}

sealed interface SharedFileView {
	data class Uploading(val fileName: String, val percent: Int?) : SharedFileView

	data class Ended(val status: ShareStatusPresentation, val item: SirenLink?) : SharedFileView

	companion object {
		fun of(start: SharedFileStart, snapshot: MediaUploadSnapshot, translations: Translations): SharedFileView =
			when (start) {
				is SharedFileStart.Scheduled -> following(start.id, snapshot, translations)
				SharedFileStart.NotLoggedIn -> warning(translations.text(TranslationKey.SHARE_FILE_NOT_SIGNED_IN), ShareStatusIcon.PERSON_ALERT)
				is SharedFileStart.StorageUnavailable -> Ended(
					ShareStatusPresentation.of(SaveSharedOutcome.StorageUnavailable(start.reason), translations),
					item = null,
				)
				SharedFileStart.NotScheduled, SharedFileStart.Gone -> failed(MediaUploadFailure.SHARE_AGAIN, null, translations)
			}

		private fun following(id: MediaUploadId, snapshot: MediaUploadSnapshot, translations: Translations): SharedFileView {
			val record = snapshot.records.firstOrNull { it.id == id }
				?: return failed(MediaUploadFailure.SHARE_AGAIN, null, translations)
			return when (record.phase) {
				MediaUploadPhase.DONE -> Ended(
					ShareStatusPresentation(
						message = translations.text(TranslationKey.MEDIA_UPLOAD_NOTICE_SAVED_TITLE),
						subtitle = record.fileName,
						icon = ShareStatusIcon.CHECKMARK,
						tone = ShareStatusTone.SUCCESS,
					),
					item = record.openLink,
				)
				MediaUploadPhase.FAILED -> failed(record.failure ?: MediaUploadFailure.SHARE_AGAIN, record.detail, translations)
				else -> Uploading(record.fileName, MediaUploadText.percent(record, snapshot.sent[id]))
			}
		}

		private fun failed(failure: MediaUploadFailure, detail: String?, translations: Translations): SharedFileView =
			Ended(
				ShareStatusPresentation(
					message = MediaUploadText.sentence(failure, detail, translations),
					subtitle = MediaUploadText.servedLines(failure, detail),
					icon = if (failure == MediaUploadFailure.SIGN_IN_AGAIN) ShareStatusIcon.PERSON_ALERT else ShareStatusIcon.WARNING_TRIANGLE,
					tone = if (failure == MediaUploadFailure.SERVER_REFUSED || failure == MediaUploadFailure.MAY_ALREADY_BE_SAVED) {
						ShareStatusTone.WARNING
					} else {
						ShareStatusTone.ERROR
					},
				),
				item = null,
			)

		private fun warning(message: String, icon: ShareStatusIcon): SharedFileView =
			Ended(ShareStatusPresentation(message = message, subtitle = null, icon = icon, tone = ShareStatusTone.WARNING), item = null)
	}
}

package com.readplace.android.core.media

import com.readplace.android.core.ApiError
import com.readplace.android.core.OAuthError
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.UploadRefused
import com.readplace.android.core.UploadState
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.IOException

class MediaUploadSweep(
	private val store: MediaUploadStore,
	private val api: ReadplaceApi,
	private val hasLiveHost: (MediaUploadRecord) -> Boolean,
	private val now: () -> Long,
) {
	suspend fun sweep(): Unit = coroutineScope {
		for (record in store.records) {
			when {
				record.phase == MediaUploadPhase.DONE -> store.delete(record.id)
				record.phase == MediaUploadPhase.FAILED || !record.scheduled || hasLiveHost(record) -> Unit
				record.confirmSentAt != null -> launch { settleLostConfirm(record, record.confirmSentAt) }
				else -> fail(record.id, MediaUploadFailure.SHARE_AGAIN)
			}
		}
	}

	private suspend fun settleLostConfirm(record: MediaUploadRecord, sentAt: Long) {
		delay(sentAt + LOST_CONFIRM_WAIT_MILLIS - now())
		val state = try {
			api.uploadState(checkNotNull(record.selfHref))
		} catch (_: UploadRefused) {
			return
		} catch (_: ApiError) {
			return
		} catch (_: OAuthError) {
			return
		} catch (_: IOException) {
			return
		}
		when (state) {
			UploadState.Accepted -> settle(record.id) {
				it.copy(phase = MediaUploadPhase.DONE, confirmSentAt = null)
			}
			is UploadState.Failed -> fail(record.id, MediaUploadFailure.SERVER_REFUSED, state.refusal.plainMessage)
			UploadState.Gone -> fail(record.id, MediaUploadFailure.MAY_ALREADY_BE_SAVED)
			is UploadState.Staged -> settle(record.id) {
				it.copy(
					phase = MediaUploadPhase.FAILED,
					confirmSentAt = null,
					failure = MediaUploadFailure.SHARE_AGAIN,
					canRetry = true,
				)
			}
		}
	}

	private fun fail(id: MediaUploadId, failure: MediaUploadFailure, detail: String? = null) {
		settle(id) {
			it.copy(phase = MediaUploadPhase.FAILED, confirmSentAt = null, failure = failure, detail = detail, canRetry = false)
		}
	}

	private fun settle(id: MediaUploadId, outcome: (MediaUploadRecord) -> MediaUploadRecord) {
		store.update(id) { if (it.isSettled) it else outcome(it) }
	}
}

package com.readplace.android.core.media

import com.readplace.android.core.ApiError
import com.readplace.android.core.OAuthError
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.UploadRefused
import com.readplace.android.core.UploadState
import java.io.IOException

/**
 * Settles the uploads a stopped process left behind, when the app opens. A record
 * whose share is still starting, or whose host is still running, is left alone.
 * One whose confirm answer was lost asks the server first, because the item may
 * already be in the list; one the server cannot answer for now waits for the next
 * open.
 */
class MediaUploadSweep(
	private val store: MediaUploadStore,
	private val api: ReadplaceApi,
	private val hasLiveHost: (MediaUploadRecord) -> Boolean,
) {
	suspend fun sweep() {
		for (record in store.records) {
			when {
				record.phase == MediaUploadPhase.DONE -> store.delete(record.id)
				record.phase == MediaUploadPhase.FAILED || !record.scheduled || hasLiveHost(record) -> Unit
				record.confirmSentAt != null -> settleLostConfirm(record)
				else -> fail(record.id, MediaUploadFailure.SHARE_AGAIN)
			}
		}
	}

	private suspend fun settleLostConfirm(record: MediaUploadRecord) {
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
			UploadState.Accepted -> store.update(record.id) {
				it.copy(phase = MediaUploadPhase.DONE, confirmSentAt = null)
			}
			is UploadState.Failed -> fail(record.id, MediaUploadFailure.SERVER_REFUSED, state.refusal.plainMessage)
			UploadState.Gone -> fail(record.id, MediaUploadFailure.MAY_ALREADY_BE_SAVED)
			is UploadState.Staged -> store.update(record.id) {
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
		store.update(id) {
			it.copy(phase = MediaUploadPhase.FAILED, confirmSentAt = null, failure = failure, detail = detail, canRetry = false)
		}
	}
}

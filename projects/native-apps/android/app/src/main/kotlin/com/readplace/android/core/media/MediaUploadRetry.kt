package com.readplace.android.core.media

class MediaUploadRetry(
	private val store: MediaUploadStore,
	private val schedule: (MediaUploadId) -> Boolean,
) {
	fun tryAgain(id: MediaUploadId) {
		val failed = store.get(id)?.takeIf { it.phase == MediaUploadPhase.FAILED && it.canRetry } ?: return
		store.update(id) {
			it.copy(
				phase = if (it.isStaged) MediaUploadPhase.CONFIRMING else MediaUploadPhase.WAITING,
				scheduled = false,
				failure = null,
				detail = null,
				canRetry = false,
				retryConfirmOnly = it.isStaged,
				jobRuns = 0,
			)
		}
		if (!schedule(id)) store.update(id) { failed }
	}
}

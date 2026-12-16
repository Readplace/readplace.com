package com.readplace.android.app

/**
 * Whether to ask for permission to post upload notifications. Asked once, by the
 * main app, the first time it opens while an upload is running: the share sheet
 * closes too soon to ask, and an upload works without it.
 */
class UploadNoticePermission(private val flags: KeyValueFlags) {
	fun claimAsk(uploadRunning: Boolean, granted: Boolean): Boolean {
		if (!uploadRunning || granted || flags.getBoolean(ASKED_KEY) == true) return false
		flags.putBoolean(ASKED_KEY, true)
		return true
	}

	private companion object {
		const val ASKED_KEY = "mediaUploads.noticePermissionAsked"
	}
}

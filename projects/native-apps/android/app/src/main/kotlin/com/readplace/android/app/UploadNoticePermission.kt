package com.readplace.android.app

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

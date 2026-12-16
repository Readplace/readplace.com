package com.readplace.android.core.media

import com.readplace.android.core.PurgeableUploadQueue

class MediaUploadPurge(
	private val store: MediaUploadStore,
	private val stopHosts: () -> Unit,
	private val clearNotices: () -> Unit,
) : PurgeableUploadQueue {
	override fun purgeAll() {
		stopHosts()
		clearNotices()
		store.purgeAll()
	}
}

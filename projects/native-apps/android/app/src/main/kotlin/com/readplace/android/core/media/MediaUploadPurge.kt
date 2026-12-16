package com.readplace.android.core.media

import com.readplace.android.core.PurgeableUploadQueue

/**
 * What sign-out does to file uploads. The hosts stop first, which cancels any
 * request in flight, then the notifications go, then the records: a run that
 * answers after this finds no record to write to, so the next reader never sees
 * the first reader's file name.
 */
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

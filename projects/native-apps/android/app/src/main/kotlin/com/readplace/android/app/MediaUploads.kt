package com.readplace.android.app

import android.content.Context
import com.readplace.android.core.media.MediaUploadStore

/** The one upload store of the process, so the share sheet, the upload host and
 * the reading list see the same records, claims and progress. */
class MediaUploads private constructor(val store: MediaUploadStore) {
	companion object {
		private var shared: MediaUploads? = null

		@Synchronized
		fun of(context: Context): MediaUploads =
			shared ?: MediaUploads(MediaUploadStore(context.applicationContext.filesDir)).also { shared = it }
	}
}

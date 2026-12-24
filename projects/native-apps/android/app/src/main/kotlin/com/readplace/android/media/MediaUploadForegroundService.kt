package com.readplace.android.media

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.ServiceCompat
import com.readplace.android.app.MediaUploads
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadRecord
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlin.time.Duration.Companion.minutes

class MediaUploadForegroundService : Service() {
	private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
	private val runs = mutableMapOf<MediaUploadId, Job>()
	private var lastStartId = 0
	private var foregroundUpload: MediaUploadId? = null

	override fun onBind(intent: Intent?): IBinder? = null

	override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
		lastStartId = startId
		val uploads = MediaUploads.of(this)
		val id = intent?.getStringExtra(MediaUploadScheduler.EXTRA_UPLOAD_ID)?.let(::MediaUploadId)
		val record = id?.let(uploads.store::get)
		if (record == null) {
			id?.let(uploads.store::release)
			if (runs.isEmpty()) ServiceCompat.startForeground(this, LEAVING_NOTICE_ID, uploads.notifications.leaving(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
			stopWhenIdle()
			return START_NOT_STICKY
		}
		val notifications = uploads.notifications
		showInForeground(record, notifications)
		val network = NetworkWait(this, limit = 10.minutes)
		uploads.store.host(record.id)
		uploads.store.release(record.id)
		val run = scope.launch(start = CoroutineStart.LAZY) {
			val post: suspend (MediaUploadNotice) -> Unit = { notice -> notifications.showRunning(record, notice) }
			val progress = launch(start = CoroutineStart.UNDISPATCHED) { notifications.notices(uploads.store, record.id).collect(post) }
			try {
				uploads.sender.runUntilSettled(record.id, network::await)
			} finally {
				uploads.store.unhost(record.id)
			}
			progress.cancel()
			runs.remove(record.id)
			if (foregroundUpload == record.id) {
				runs.keys.firstNotNullOfOrNull(uploads.store::get)?.let { showInForeground(it, notifications) }
			}
			notifications.clearRunning(record)
			notifications.showSettled(uploads.store.get(record.id))
			stopWhenIdle()
		}
		runs[record.id] = run
		run.start()
		return START_NOT_STICKY
	}

	private fun showInForeground(record: MediaUploadRecord, notifications: MediaUploadNotifications) {
		ServiceCompat.startForeground(this, record.jobId, notifications.starting(record), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
		foregroundUpload = record.id
	}

	private fun stopWhenIdle() {
		if (runs.isNotEmpty()) return
		stopForeground(STOP_FOREGROUND_REMOVE)
		stopSelf(lastStartId)
	}

	private companion object {
		const val LEAVING_NOTICE_ID = Int.MAX_VALUE
	}

	override fun onDestroy() {
		scope.cancel()
		super.onDestroy()
	}
}

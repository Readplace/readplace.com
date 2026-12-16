package com.readplace.android.media

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import com.readplace.android.app.MediaUploads
import com.readplace.android.core.media.MediaUploadId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlin.time.Duration.Companion.minutes

/** Runs uploads as a `dataSync` foreground service, on API 29 to 33. The
 * scheduler claimed the record when it started the service, so a sweep cannot
 * fail it before the run takes the claim over. */
class MediaUploadForegroundService : Service() {
	private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
	private val runs = mutableMapOf<MediaUploadId, Job>()

	override fun onBind(intent: Intent?): IBinder? = null

	override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
		val uploads = MediaUploads.of(this)
		val id = intent?.getStringExtra(MediaUploadScheduler.EXTRA_UPLOAD_ID)?.let(::MediaUploadId)
		val record = id?.let(uploads.store::get)
		if (record == null) {
			id?.let(uploads.store::release)
			stopWhenIdle()
			return START_NOT_STICKY
		}
		val notifications = uploads.notifications
		startForeground(record.jobId, notifications.starting(record), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
		val network = NetworkWait(this, limit = 10.minutes)
		uploads.store.release(record.id)
		runs[record.id] = scope.launch(start = CoroutineStart.UNDISPATCHED) {
			val post: suspend (MediaUploadNotice) -> Unit = { notice -> notifications.showRunning(record, notice) }
			val progress = launch(start = CoroutineStart.UNDISPATCHED) { notifications.notices(uploads.store, record.id).collect(post) }
			uploads.sender.runUntilSettled(record.id, network::await)
			progress.cancel()
			notifications.clearRunning(record)
			notifications.showSettled(uploads.store.get(record.id))
			runs.remove(record.id)
			stopWhenIdle()
		}
		return START_NOT_STICKY
	}

	private fun stopWhenIdle() {
		if (runs.isNotEmpty()) return
		stopForeground(STOP_FOREGROUND_REMOVE)
		stopSelf()
	}

	override fun onDestroy() {
		scope.cancel()
		super.onDestroy()
	}
}

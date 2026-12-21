package com.readplace.android.media

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadRecord
import com.readplace.android.core.media.MediaUploadStore

class MediaUploadScheduler(
	private val context: Context,
	private val store: MediaUploadStore,
) {
	private val jobs: JobScheduler get() = context.getSystemService(JobScheduler::class.java)

	fun schedule(id: MediaUploadId): Boolean {
		val record = store.get(id) ?: return false
		val accepted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
			scheduleJob(record)
		} else {
			startService(record)
		}
		if (accepted) store.update(id) { it.copy(scheduled = true) }
		return accepted
	}

	fun hasLiveHost(record: MediaUploadRecord): Boolean =
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
			jobs.getPendingJob(record.jobId) != null
		} else {
			store.isClaimed(record.id) || store.isHosted(record.id)
		}

	fun stopAll() {
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
			for (record in store.records) jobs.cancel(record.jobId)
		} else {
			context.stopService(Intent(context, MediaUploadForegroundService::class.java))
		}
	}

	@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
	private fun scheduleJob(record: MediaUploadRecord): Boolean {
		val job = JobInfo.Builder(record.jobId, ComponentName(context, MediaUploadJobService::class.java))
			.setUserInitiated(true)
			.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
			.setEstimatedNetworkBytes(JobInfo.NETWORK_BYTES_UNKNOWN.toLong(), record.byteLength ?: JobInfo.NETWORK_BYTES_UNKNOWN.toLong())
			.setPersisted(false)
		if (!record.retryConfirmOnly) job.setClipData(readGrant(record), Intent.FLAG_GRANT_READ_URI_PERMISSION)
		return runCatching { jobs.schedule(job.build()) == JobScheduler.RESULT_SUCCESS }.getOrDefault(false)
	}

	private fun startService(record: MediaUploadRecord): Boolean {
		val intent = Intent(context, MediaUploadForegroundService::class.java).putExtra(EXTRA_UPLOAD_ID, record.id.raw)
		if (!record.retryConfirmOnly) {
			intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
			intent.clipData = readGrant(record)
		}
		if (!store.claim(record.id)) return false
		val started = runCatching { ContextCompat.startForegroundService(context, intent) }.isSuccess
		if (!started) store.release(record.id)
		return started
	}

	private fun readGrant(record: MediaUploadRecord): ClipData = ClipData.newRawUri(null, Uri.parse(record.uri))

	companion object {
		const val EXTRA_UPLOAD_ID = "com.readplace.android.media.UPLOAD_ID"
	}
}

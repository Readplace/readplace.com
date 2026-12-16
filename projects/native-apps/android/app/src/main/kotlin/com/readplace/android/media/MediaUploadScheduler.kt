package com.readplace.android.media

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadRecord
import com.readplace.android.core.media.MediaUploadStore

/**
 * Hands an upload to the host that runs it: a user-initiated data transfer job
 * from API 34, a `dataSync` foreground service before it. Both carry the file's
 * read grant, so the upload outlives the share sheet. It must be called while the
 * share sheet is visible: both hosts may only start from a visible app.
 */
class MediaUploadScheduler(
	private val context: Context,
	private val store: MediaUploadStore,
) {
	private val jobs: JobScheduler get() = context.getSystemService(JobScheduler::class.java)

	/** Whether the system took the work. A refused upload's record is deleted. */
	fun schedule(id: MediaUploadId): Boolean {
		val record = store.get(id) ?: return false
		val accepted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
			scheduleJob(record)
		} else {
			startService(record)
		}
		if (accepted) store.update(id) { it.copy(scheduled = true) } else store.delete(id)
		return accepted
	}

	fun hasLiveHost(record: MediaUploadRecord): Boolean =
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
			jobs.getPendingJob(record.jobId) != null
		} else {
			store.isClaimed(record.id)
		}

	/** Stops every host, which cancels any request in flight. */
	fun stopAll() {
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
			for (record in store.records) jobs.cancel(record.jobId)
		} else {
			context.stopService(Intent(context, MediaUploadForegroundService::class.java))
		}
	}

	private fun scheduleJob(record: MediaUploadRecord): Boolean {
		val job = JobInfo.Builder(record.jobId, ComponentName(context, MediaUploadJobService::class.java))
			.setUserInitiated(true)
			.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
			.setEstimatedNetworkBytes(JobInfo.NETWORK_BYTES_UNKNOWN.toLong(), record.byteLength ?: JobInfo.NETWORK_BYTES_UNKNOWN.toLong())
			.setClipData(readGrant(record), Intent.FLAG_GRANT_READ_URI_PERMISSION)
			.setPersisted(false)
			.build()
		return jobs.schedule(job) == JobScheduler.RESULT_SUCCESS
	}

	private fun startService(record: MediaUploadRecord): Boolean {
		val intent = Intent(context, MediaUploadForegroundService::class.java)
			.putExtra(EXTRA_UPLOAD_ID, record.id.raw)
			.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
		intent.clipData = readGrant(record)
		if (!store.claim(record.id)) return false
		val started = runCatching { context.startForegroundService(intent) != null }.getOrDefault(false)
		if (!started) store.release(record.id)
		return started
	}

	private fun readGrant(record: MediaUploadRecord): ClipData = ClipData.newRawUri(null, Uri.parse(record.uri))

	companion object {
		const val EXTRA_UPLOAD_ID = "com.readplace.android.media.UPLOAD_ID"
	}
}

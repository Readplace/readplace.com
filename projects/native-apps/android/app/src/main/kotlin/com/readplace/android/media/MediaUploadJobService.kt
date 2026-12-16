package com.readplace.android.media

import android.app.job.JobParameters
import android.app.job.JobService
import com.readplace.android.app.MediaUploads
import com.readplace.android.core.media.MediaRunResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** Runs an upload as a user-initiated data transfer job, from API 34. The job id
 * is the record's, so the job needs nothing else to find it. */
class MediaUploadJobService : JobService() {
	private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
	private val runs = mutableMapOf<Int, Job>()

	override fun onStartJob(params: JobParameters): Boolean {
		val uploads = MediaUploads.of(this)
		val record = uploads.store.records.firstOrNull { it.jobId == params.jobId } ?: return false
		val notifications = uploads.notifications
		setNotification(params, record.jobId, notifications.starting(record), JOB_END_NOTIFICATION_POLICY_REMOVE)
		runs[params.jobId] = scope.launch {
			val post: suspend (MediaUploadNotice) -> Unit = { notice ->
				setNotification(params, record.jobId, notifications.build(notice), JOB_END_NOTIFICATION_POLICY_REMOVE)
			}
			val progress = launch(start = CoroutineStart.UNDISPATCHED) { notifications.notices(uploads.store, record.id).collect(post) }
			val result = uploads.sender.run(record.id)
			progress.cancel()
			notifications.showSettled(uploads.store.get(record.id))
			runs.remove(params.jobId)
			jobFinished(params, result == MediaRunResult.RetryLater)
		}
		return true
	}

	/** The system stopped the job, so it runs it again later: the record says
	 * where the next run picks up. */
	override fun onStopJob(params: JobParameters): Boolean {
		runs.remove(params.jobId)?.cancel()
		return true
	}

	override fun onDestroy() {
		scope.cancel()
		super.onDestroy()
	}
}

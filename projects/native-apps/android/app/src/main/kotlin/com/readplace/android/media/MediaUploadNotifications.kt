package com.readplace.android.media

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import com.readplace.android.R
import com.readplace.android.app.MainActivity
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadRecord
import com.readplace.android.core.media.MediaUploadStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.mapNotNull

/** Builds and posts the upload notifications. Tapping one opens the app. A
 * running upload's notification uses its job id; a settled one is posted under
 * its own id, so the host ending cannot take it away. */
class MediaUploadNotifications(
	private val context: Context,
	private val translations: Translations,
) {
	private val manager: NotificationManager get() = context.getSystemService(NotificationManager::class.java)

	/** The running upload's notice each time what it says changes, not for every
	 * chunk sent. */
	fun notices(store: MediaUploadStore, id: MediaUploadId): Flow<MediaUploadNotice> =
		store.snapshots.mapNotNull { snapshot ->
			snapshot.records.firstOrNull { it.id == id }?.let { MediaUploadNotice.of(it, snapshot.sent[id], translations) }
		}.distinctUntilChanged()

	fun build(notice: MediaUploadNotice): Notification {
		ensureChannel()
		val open = PendingIntent.getActivity(
			context,
			0,
			Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
			PendingIntent.FLAG_IMMUTABLE,
		)
		val builder = NotificationCompat.Builder(context, CHANNEL_ID)
			.setSmallIcon(R.drawable.ic_notification_upload)
			.setContentTitle(notice.title)
			.setContentText(notice.text)
			.setSubText(notice.subText)
			.setStyle(NotificationCompat.BigTextStyle().bigText(notice.text))
			.setContentIntent(open)
			.setOngoing(notice.ongoing)
			.setOnlyAlertOnce(true)
			.setAutoCancel(!notice.ongoing)
			.setCategory(NotificationCompat.CATEGORY_PROGRESS)
		if (notice.ongoing) builder.setProgress(FULL, notice.percent ?: 0, notice.percent == null)
		return builder.build()
	}

	fun starting(record: MediaUploadRecord): Notification = build(MediaUploadNotice.of(record, sentBytes = null, translations))

	fun showRunning(record: MediaUploadRecord, notice: MediaUploadNotice) {
		manager.notify(record.jobId, build(notice))
	}

	fun clearRunning(record: MediaUploadRecord) {
		manager.cancel(record.jobId)
	}

	/** Posts how an upload ended. A record still running, or gone because sign-out
	 * purged it, posts nothing. */
	fun showSettled(record: MediaUploadRecord?) {
		if (record == null || !record.isSettled) return
		manager.notify(settledId(record), build(MediaUploadNotice.of(record, sentBytes = null, translations)))
	}

	fun clear(records: List<MediaUploadRecord>) {
		for (record in records) {
			manager.cancel(record.jobId)
			manager.cancel(settledId(record))
		}
	}

	private fun ensureChannel() {
		val channel = NotificationChannel(
			CHANNEL_ID,
			translations.text(TranslationKey.MEDIA_UPLOAD_CHANNEL_NAME),
			NotificationManager.IMPORTANCE_LOW,
		)
		channel.description = translations.text(TranslationKey.MEDIA_UPLOAD_CHANNEL_DESCRIPTION)
		manager.createNotificationChannel(channel)
	}

	private fun settledId(record: MediaUploadRecord): Int = -record.jobId

	companion object {
		const val CHANNEL_ID = "media-uploads"
		private const val FULL = 100
	}
}

package com.readplace.android.media

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.readplace.android.R
import com.readplace.android.app.MainActivity
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.core.media.MediaUploadRecord
import com.readplace.android.core.media.MediaUploadStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.mapNotNull

class MediaUploadNotifications(
	private val context: Context,
	private val translations: Translations,
	private val clock: () -> Long,
) {
	private val manager: NotificationManager get() = context.getSystemService(NotificationManager::class.java)

	fun notices(store: MediaUploadStore, id: MediaUploadId): Flow<MediaUploadNotice> =
		flow {
			var shown: MediaUploadNotice? = null
			var shownAt = 0L
			store.snapshots.mapNotNull { snapshot ->
				snapshot.records.firstOrNull { it.id == id }?.let { MediaUploadNotice.of(it, snapshot.sent[id], translations) }
			}.collect { notice ->
				val last = shown
				val at = clock()
				val progressOnly = last != null && notice.percent != null && last.percent != null
				if (notice != last && (!progressOnly || at - shownAt >= PROGRESS_INTERVAL_MILLIS)) {
					shown = notice
					shownAt = at
					emit(notice)
				}
			}
		}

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

	fun leaving(): Notification =
		build(
			MediaUploadNotice(
				title = translations.text(TranslationKey.MEDIA_UPLOAD_CHANNEL_NAME),
				text = translations.text(TranslationKey.MEDIA_UPLOAD_STATUS_PREPARING),
				subText = null,
				percent = null,
				ongoing = true,
			),
		)

	fun starting(record: MediaUploadRecord): Notification = build(MediaUploadNotice.of(record, sentBytes = null, translations))

	fun showRunning(record: MediaUploadRecord, notice: MediaUploadNotice) {
		manager.notify(record.jobId, build(notice))
	}

	fun clearRunning(record: MediaUploadRecord) {
		manager.cancel(record.jobId)
	}

	fun showSettled(record: MediaUploadRecord?) {
		if (record == null || !record.isSettled) return
		manager.notify(settledId(record), build(MediaUploadNotice.of(record, sentBytes = null, translations)))
	}

	fun clearAll() {
		for (posted in manager.activeNotifications) {
			if (posted.notification.category == NotificationCompat.CATEGORY_PROGRESS) manager.cancel(posted.id)
		}
	}

	private fun ensureChannel() {
		val channel = NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_LOW)
			.setName(translations.text(TranslationKey.MEDIA_UPLOAD_CHANNEL_NAME))
			.setDescription(translations.text(TranslationKey.MEDIA_UPLOAD_CHANNEL_DESCRIPTION))
			.build()
		NotificationManagerCompat.from(context).createNotificationChannel(channel)
	}

	private fun settledId(record: MediaUploadRecord): Int = -record.jobId

	companion object {
		const val CHANNEL_ID = "media-uploads"
		private const val FULL = 100
		private const val PROGRESS_INTERVAL_MILLIS = 1_000L
	}
}

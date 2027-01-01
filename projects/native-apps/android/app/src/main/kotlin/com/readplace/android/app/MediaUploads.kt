package com.readplace.android.app

import android.content.Context
import android.os.Build
import android.os.SystemClock
import com.readplace.android.BuildConfig
import com.readplace.android.R
import com.readplace.android.core.AppConfig
import com.readplace.android.core.EphemeralCookieJar
import com.readplace.android.core.NativeCleartextPolicy
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.ShareTarget
import com.readplace.android.core.UnseenSave
import com.readplace.android.core.media.MediaUploadPurge
import com.readplace.android.core.media.MediaUploadRetry
import com.readplace.android.core.media.MediaUploadStore
import com.readplace.android.core.media.MediaUploadSweep
import com.readplace.android.core.media.SendMediaFile
import com.readplace.android.core.media.StorageUpload
import com.readplace.android.media.MediaUploadNotifications
import com.readplace.android.media.MediaUploadScheduler
import com.readplace.android.media.SharedFileSource
import com.readplace.android.share.SendSharedFile
import kotlinx.coroutines.Dispatchers
import okhttp3.OkHttpClient

class MediaUploads private constructor(context: Context) {
	private val shareTarget = ShareTarget(
		PreferenceReaderChoiceStorage(
			context.getSharedPreferences(PreferenceReaderChoiceStorage.PREFERENCES_NAME, Context.MODE_PRIVATE),
		),
	)
	val store = MediaUploadStore(context.filesDir)
	val scheduler = MediaUploadScheduler(context, store)
	val notifications = MediaUploadNotifications(context, ResourceTranslations(context.resources), SystemClock::elapsedRealtime)
	val sender: SendMediaFile by lazy { SendMediaFile(
		store = store,
		api = api,
		storage = StorageUpload(NativeCleartextPolicy.forEnvironment(AppConfig.serverEnvironment), Dispatchers.IO),
		files = SharedFileSource(context),
		ioDispatcher = Dispatchers.IO,
		now = System::currentTimeMillis,
		recordSave = UnseenSave(context.filesDir)::record,
	) }
	val sweep: MediaUploadSweep by lazy { MediaUploadSweep(store, api, scheduler::hasLiveHost, System::currentTimeMillis) }
	val starter = SendSharedFile(
		tokens = ProcessCredentials.of(context).store,
		store = store,
		schedule = scheduler::schedule,
		now = System::currentTimeMillis,
		shareReadlists = { shareTarget.hrefs },
	)
	val retry = MediaUploadRetry(store, scheduler::schedule)
	val purge = MediaUploadPurge(
		store = store,
		stopHosts = scheduler::stopAll,
		clearNotices = notifications::clearAll,
	)

	private val api: ReadplaceApi by lazy {
		val credentials = ProcessCredentials.of(context)
		ReadplaceApi(
			baseUrl = AppConfig.serverBaseUrl,
			client = OkHttpClient.Builder()
				.addNetworkInterceptor(NativeCleartextPolicy.forEnvironment(AppConfig.serverEnvironment))
				.cookieJar(EphemeralCookieJar())
				.build(),
			oauth = credentials.oauth,
			nativeUserAgent = AppConfig.nativeUserAgent(BuildConfig.VERSION_CODE, Build.VERSION.RELEASE),
			requestLanguage = { context.getString(R.string.request_language) },
			ioDispatcher = Dispatchers.IO,
		)
	}

	companion object {
		private var shared: MediaUploads? = null

		@Synchronized
		fun of(context: Context): MediaUploads =
			shared ?: MediaUploads(context.applicationContext).also { shared = it }
	}
}

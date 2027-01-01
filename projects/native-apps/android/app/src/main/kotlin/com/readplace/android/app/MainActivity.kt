package com.readplace.android.app

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.database.ContentObserver
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.withResumed
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.readplace.android.BuildConfig
import com.readplace.android.R
import com.readplace.android.core.AppConfig
import com.readplace.android.core.AuthEvent
import com.readplace.android.core.AuthReason
import com.readplace.android.core.CaptureTrigger
import com.readplace.android.core.DiscoveryHttpCache
import com.readplace.android.core.LastViewedReadlist
import com.readplace.android.core.NativeCleartextPolicy
import com.readplace.android.core.OfflineDownloadManifest
import com.readplace.android.core.OfflineReaderCopy
import com.readplace.android.core.OfflineReaderPages
import com.readplace.android.core.OfflineReadingDiagnostics
import com.readplace.android.core.OfflineReadlistSnapshot
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.SavedListHolder
import com.readplace.android.core.ShareArtifacts
import com.readplace.android.core.ShareTarget
import com.readplace.android.core.SloganDiagnostics
import com.readplace.android.core.UnseenSave
import com.readplace.android.core.UploadJobStore
import com.readplace.android.core.initWebAuthFlow
import com.readplace.android.media.SharedFileSource
import com.readplace.android.share.SharedMediaFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import java.io.File
import java.time.Clock
import java.time.Instant
import kotlin.coroutines.resume
import kotlin.random.Random
import kotlin.random.nextULong

/** How long each slogan stands before it hands over to the next — the storm's
 * 12-second cycle, matching iOS. */
private const val SLOGAN_INTERVAL_MILLIS = 12_000L

/**
 * The app's composition root. It is also the activity the OAuth redirect returns
 * to (singleTask + the `readplace://oauth-callback/android` intent filter), so it
 * forwards that intent and its own resume to the auth relay.
 */
class MainActivity : ComponentActivity() {
	private val relays = AuthRelays()
	private val foreground = MutableStateFlow(false)

	private lateinit var session: AppSession
	private lateinit var ageGate: AgeGate
	private lateinit var intro: LaunchIntroModel
	private lateinit var savedList: SavedListHolder

	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		// API 35+ enforces this; the call brings 29-34 in line so the intro fills behind the system bars.
		enableEdgeToEdge()
		val credentials = ProcessCredentials.of(this)
		credentials.oauth.recordAuthEvent(AuthEvent.CONTEXT_STARTED)
		val store = credentials.store
		val flags = PreferenceFlags(getSharedPreferences(PreferenceFlags.PREFERENCES_NAME, Context.MODE_PRIVATE))
		val jobs = UploadJobStore(filesDir, Dispatchers.IO)
		val unseenSave = UnseenSave(filesDir)
		val discoveryCache = DiscoveryHttpCache(cacheDir)
		val mediaUploads = MediaUploads.of(this)
		val offlineFiles = File(filesDir, "offline-reading")
		val readerCopy = OfflineReaderCopy(offlineFiles, Dispatchers.IO, now = { Instant.now() })
		val manifest = OfflineDownloadManifest(offlineFiles, Dispatchers.IO)
		val snapshot = OfflineReadlistSnapshot(
			offlineFiles,
			Dispatchers.IO,
			now = { Instant.now() },
			diagnostics = OfflineReadingDiagnostics { failure -> Log.w("OfflineReading", "offline copy failed: $failure") },
		)
		val readerPages = OfflineReaderPages(offlineFiles, Dispatchers.IO, now = { Instant.now() }, currentGeneration = { snapshot.generation })
		val translations = ResourceTranslations(resources)
		val customTabAuth = CustomTabAuth(this, relays, translations)
		val readerChoices = PreferenceReaderChoiceStorage(
			getSharedPreferences(PreferenceReaderChoiceStorage.PREFERENCES_NAME, Context.MODE_PRIVATE),
		)
		val lastViewed = LastViewedReadlist(readerChoices)
		val shareTarget = ShareTarget(readerChoices)

		session = AppSession(
			baseUrl = AppConfig.serverBaseUrl,
			store = store,
			oauth = credentials.oauth,
			newClientBuilder = {
				OkHttpClient.Builder()
					.addNetworkInterceptor(NativeCleartextPolicy.forEnvironment(AppConfig.serverEnvironment))
			},
			nativeUserAgent = AppConfig.nativeUserAgent(BuildConfig.VERSION_CODE, Build.VERSION.RELEASE),
			requestLanguage = { applicationContext.getString(R.string.request_language) },
			ioDispatcher = Dispatchers.IO,
			scope = lifecycleScope,
			makeWebAuthFlow = { oauth -> initWebAuthFlow(present = { url -> customTabAuth.present(url) }, oauth = oauth) },
			webDataWiper = WebViewDataWiper(applicationContext),
			shareArtifacts = ShareArtifacts(jobs, unseenSave, discoveryCache, mediaUploads.purge),
			offlineReading = snapshot,
			sloganDiagnostics = SloganDiagnostics { failure -> Log.w("Slogans", "slogan load failed: $failure") },
			// A deliberate sign-out forgets the reader's readlist/share choices; a
			// forced or expiry logout preserves them, so only this action clears them.
			forgetReaderChoices = {
				lastViewed.forget()
				shareTarget.forget()
			},
		)

		savedList = SavedListHolder(savedInstanceState?.getString(SAVED_LIST))
		lifecycleScope.launch { savedList.clearWhenSignedOut(session.isLoggedIn) }

		val api = session.makeApi()
		ageGate = AgeGate(
			source = PlayAgeSignalSource(this),
			isLoggedIn = { session.isLoggedIn.value },
			report = { range, approval -> api.reportAgeRange(range, approval) },
			forceLogout = { session.forceLogout() },
			scope = lifecycleScope,
		)
		ageGate.start()
		val captor = HtmlCaptor(this) { findViewById(android.R.id.content) }
		val heal = HealBlockedArticle(api, captor)
		val drain = DrainUploadJobs(api, captor, jobs, now = { Instant.now() })
		val prefetcher = ReaderPrefetcher(this) { findViewById(android.R.id.content) }
		val download = DownloadUnreadOffline(api, snapshot, prefetcher, manifest, readerPages)
		val createReadingList: () -> ReadingListViewModel = {
			ReadingListViewModel(
				api = api,
				snapshot = snapshot,
				unseenSave = unseenSave,
				lastViewed = lastViewed,
				shareTarget = shareTarget,
				healBlockedArticle = { url -> heal.run(url, CaptureTrigger.MANUAL) },
				healArticleAutomatically = { url -> heal.run(url, CaptureTrigger.AUTOMATIC) },
				automaticCaptureAttempts = AutomaticCaptureAttempts(flags),
				reportAutomaticCaptureFailure = { failure -> Log.i("Capture", "automatic capture failed: $failure") },
				drainUploadJobs = { drain.run() },
				uploads = mediaUploads.store,
				retryUpload = mediaUploads.retry::tryAgain,
				downloadUnreadOffline = { request, report -> download.run(request, report) },
				manifest = manifest,
				onSessionExpired = { session.forceLogout() },
				now = { Instant.now() },
				reportProcessingRefreshFailure = { failure -> Log.i("ProcessingRefresh", "row refresh failed: $failure") },
				readerCopy = readerCopy,
				readerPages = readerPages,
				translations = translations,
				recorder = savedList.recorder(),
				scope = lifecycleScope,
			)
		}

		val reduceMotionSetting = SystemReduceMotion(contentResolver)
		val reduceMotionUpdates = reduceMotionSetting.updates()
		val reduceMotion = reduceMotionSetting.current()
		intro = ViewModelProvider(
			this,
			viewModelFactory {
				initializer {
					val music = SystemIntroMusic(applicationContext)
					LaunchIntroOwner(
						model = LaunchIntroModel(
							seen = LaunchIntroSeen(flags),
							music = music,
							mutePreference = IntroMutePreference(flags),
							reduceMotion = reduceMotion,
							isLoggedIn = store.isLoggedIn,
						),
						music = music,
					)
				}
			},
		).get(LaunchIntroOwner::class).model

		// The sign-in motion's clock and seed are fixed here, at the root, before the
		// intro or login appears: the storm clock starts at app launch and, held in an
		// Activity-scoped ViewModel, survives recreation and signing back out to login
		// so no second storm begins where the first left off.
		val rotation = ViewModelProvider(
			this,
			viewModelFactory {
				initializer {
					SloganRotationOwner(
						SloganRotation(
							seed = Random.nextULong(),
							intervalMillis = SLOGAN_INTERVAL_MILLIS,
							startedAt = Instant.now(),
							fallback = translations.text(TranslationKey.LOGIN_FALLBACK_SLOGAN),
						),
					)
				}
			},
		).get(SloganRotationOwner::class).rotation

		handleCallback(intent)
		settleUploads(mediaUploads)

		setContent {
			ReadplaceTheme {
				Surface(modifier = Modifier.fillMaxSize()) {
					Root(
						session = session,
						ageGate = ageGate,
						createReadingList = createReadingList,
						intro = intro,
						rotation = rotation,
						reduceMotion = reduceMotionUpdates
							.collectAsStateWithLifecycle(initialValue = reduceMotion).value,
						isForeground = foreground.collectAsStateWithLifecycle().value,
						loadSlogans = { session.makeSloganSource().load() },
						onOpenExternally = ::openExternally,
						onPickFiles = { pickFiles.launch(SharedMediaFile.MEDIA_TYPES.toTypedArray()) },
						onOpenPlay = { openExternally("market://details?id=$packageName") },
						applySystemBarIcons = ::applySystemBarIcons,
						translations = translations,
					)
				}
			}
		}
	}

	private val askNoticePermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

	private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { picked ->
		lifecycleScope.launch { uploadPicked(picked) }
	}

	private suspend fun uploadPicked(picked: List<Uri>) {
		val source = SharedFileSource(this)
		val files = withContext(Dispatchers.IO) { picked.map { SharedMediaFile.described(it.toString(), source::facts) } }
		val mediaUploads = MediaUploads.of(this)
		lifecycle.withResumed {
			mediaUploads.starter.startEach(files, readlists = emptySet())
			askForNotices(mediaUploads)
		}
	}

	private fun settleUploads(mediaUploads: MediaUploads) {
		askForNotices(mediaUploads)
		lifecycleScope.launch { mediaUploads.sweep.sweep() }
	}

	private fun askForNotices(mediaUploads: MediaUploads) {
		val permission = UploadNoticePermission(
			PreferenceFlags(getSharedPreferences(PreferenceFlags.PREFERENCES_NAME, Context.MODE_PRIVATE)),
		)
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
			val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
			val running = mediaUploads.store.records.any { !it.isSettled }
			if (permission.claimAsk(running, granted)) askNoticePermission.launch(Manifest.permission.POST_NOTIFICATIONS)
		}
	}

	override fun onSaveInstanceState(outState: Bundle) {
		super.onSaveInstanceState(outState)
		outState.putString(SAVED_LIST, savedList.encoded())
	}

	override fun onNewIntent(intent: Intent) {
		super.onNewIntent(intent)
		setIntent(intent)
		handleCallback(intent)
	}

	override fun onResume() {
		super.onResume()
		foreground.value = true
		relays.onResume()
		ageGate.onForeground()
	}

	override fun onPause() {
		foreground.value = false
		super.onPause()
	}

	private fun handleCallback(intent: Intent?) {
		val data = intent?.data ?: return
		if (data.scheme == AppConfig.CALLBACK_SCHEME) relays.onCallback(data.toString())
	}

	/** Anything that is not our own auth is handed to the system untouched: on
	 * Android the default browser already carries the user's session, and a link
	 * to another site must stay eligible for that site's own app. */
	private fun openExternally(url: String) {
		startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
	}

	private fun applySystemBarIcons(needLightIcons: Boolean) {
		val controller = WindowCompat.getInsetsController(window, window.decorView)
		controller.isAppearanceLightStatusBars = !needLightIcons
		controller.isAppearanceLightNavigationBars = !needLightIcons
	}

	private companion object {
		const val SAVED_LIST = "readingList.savedList"
	}
}

/**
 * Clears the reader's traces from the process-wide WebView store on sign-out.
 * Android's CookieManager offers no per-host enumeration, so the whole jar goes —
 * the reader is the only thing this app ever loads in a WebView, so nothing of
 * value is lost — along with every non-cookie data type, so a signed-out
 * account's reading history does not stay on disk.
 */
private class WebViewDataWiper(private val context: Context) : WebDataWiper {
	/** Never throws, matching the iOS seam's non-throwing contract: a device whose
	 * WebView provider is missing must still finish signing out. */
	override suspend fun wipe(serverHost: String) = withContext(Dispatchers.Main) {
		try {
			suspendCancellableCoroutine { continuation ->
				CookieManager.getInstance().removeAllCookies { continuation.resume(Unit) }
			}
			CookieManager.getInstance().flush()
			WebStorage.getInstance().deleteAllData()
			WebView(context).run {
				clearCache(true)
				destroy()
			}
		} catch (_: RuntimeException) {
		}
	}
}

private class SystemReduceMotion(private val resolver: ContentResolver) : ReduceMotionSetting {
	override fun current(): Boolean =
		Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

	override fun observe(onChange: () -> Unit): AutoCloseable {
		val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
			override fun onChange(selfChange: Boolean) = onChange()
		}
		resolver.registerContentObserver(
			Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
			false,
			observer,
		)
		return AutoCloseable { resolver.unregisterContentObserver(observer) }
	}
}

@Composable
private fun Root(
	session: AppSession,
	ageGate: AgeGate,
	createReadingList: () -> ReadingListViewModel,
	intro: LaunchIntroModel,
	rotation: SloganRotation,
	reduceMotion: Boolean,
	isForeground: Boolean,
	loadSlogans: suspend () -> List<String>,
	onOpenExternally: (String) -> Unit,
	onPickFiles: () -> Unit,
	onOpenPlay: () -> Unit,
	applySystemBarIcons: (needLightIcons: Boolean) -> Unit,
	translations: Translations,
) {
	val isLoggedIn by session.isLoggedIn.collectAsState()
	val ageState by ageGate.state.collectAsState()
	val introPhase by intro.phase.collectAsState()
	val introBackdropIsDark = LaunchIntro.overlay(introPhase).usesDarkBackdrop
	val brand = LocalBrandColors.current
	val scope = androidx.compose.runtime.rememberCoroutineScope()
	var authErrorText by remember { mutableStateOf<String?>(null) }
	var authBusy by remember { mutableStateOf(false) }
	val context = androidx.compose.ui.platform.LocalContext.current

	LaunchedEffect(isLoggedIn, isForeground) {
		intro.sync(isLoggedIn = isLoggedIn, isForeground = isForeground)
	}

	fun authenticate(start: suspend () -> Result<Unit>?) {
		if (authBusy) return
		authBusy = true
		authErrorText = null
		scope.launch {
			try {
				if (!ageGate.awaitAllowsSignIn()) return@launch
				authErrorText = signInErrorText(start(), translations)
			} finally {
				authBusy = false
			}
		}
	}

	Box(modifier = Modifier.fillMaxSize()) {
		val refused = ageState as? AgeGateState.Refused
		if (refused != null) {
			AgeRefusedScreen(text = ageRefusalText(refused.refusal, refused.serverMessage, translations))
		} else if (isLoggedIn) {
			val listViewModel = remember { createReadingList() }
			val appearance = listViewModel.state.collectAsState().value.appearance
			val listIsDark = AppearancePresentation.isDark(appearance, isSystemInDarkTheme())
			val surface = when {
				introBackdropIsDark -> SystemBarSurface.LAUNCH_INTRO
				listIsDark -> SystemBarSurface.READING_LIST_DARK
				else -> SystemBarSurface.READING_LIST_LIGHT
			}
			SideEffect { applySystemBarIcons(AppearancePresentation.systemBarsNeedLightIcons(surface)) }
			ReadplaceTheme(darkTheme = listIsDark) {
				Surface(modifier = Modifier.fillMaxSize()) {
					ReadingListScreen(
						viewModel = listViewModel,
						now = Instant.now(),
						isForeground = isForeground,
						onPickFiles = onPickFiles,
						translations = translations,
						onSignOut = {
							scope.launch {
								listViewModel.stopOfflineDownload()
								session.logout()
								intro.replay()
							}
						},
						// The account-deletion bridge: the account is already gone, so drop
						// local credentials without a server revoke — and, unlike a deliberate
						// sign-out, keep the reader's readlist/share choices.
						onForcedLogout = {
							scope.launch {
								listViewModel.stopOfflineDownload()
								session.forceLogout()
							}
						},
						onOpenExternally = onOpenExternally,
					)
				}
			}
		} else {
			val surface = if (introBackdropIsDark) SystemBarSurface.LAUNCH_INTRO else SystemBarSurface.LOGIN
			LaunchedEffect(Unit) { ProcessCredentials.of(context).oauth.recordAuthEvent(AuthEvent.LOGIN_PROMPT_SHOWN, reason = AuthReason.NO_CREDENTIALS) }
			SideEffect { applySystemBarIcons(AppearancePresentation.systemBarsNeedLightIcons(surface)) }
			LoginScreen(
				rotation = rotation,
				loadSlogans = loadSlogans,
				errorText = authErrorText,
				reduceMotion = reduceMotion,
				isForeground = isForeground,
				intro = intro,
				onLogin = { authenticate { session.startLogin() } },
				onSignup = { authenticate { session.startSignup() } },
				onOpenPrivacyPolicy = {
					context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(AppConfig.privacyPolicyUrl)))
				},
				busy = authBusy,
			)
		}
		if (ageState == AgeGateState.VerificationPrompt) {
			AgeVerificationPrompt(
				onOpenPlay = onOpenPlay,
				onDismiss = ageGate::dismissVerification,
				modifier = Modifier.align(Alignment.BottomCenter),
			)
		}
		LaunchIntroOverlay(model = intro, brand = brand)
	}
}

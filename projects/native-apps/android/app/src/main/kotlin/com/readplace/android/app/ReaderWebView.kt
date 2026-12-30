package com.readplace.android.app

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Environment
import android.util.Log
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.DialogProperties
import com.readplace.android.core.AppConfig
import com.readplace.android.core.Translations
import com.readplace.android.core.articleDownloadHeaders
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.launch
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Cookie
import java.io.ByteArrayInputStream

/**
 * Presents the server's authenticated reader in a WebView — the app acting as a
 * browser over the server's HTML. The reader page and its in-reader XHRs are
 * cookie-session authenticated, so the prefetched session cookie is injected into
 * the web view's cookie store before the first navigation. The server's reader
 * reports back when its own mark-read request completes (an XHR a navigation
 * client can't observe), so the sheet can close and the row can leave the list. An
 * in-process WebView is required over a Custom Tab because only it allows cookie
 * injection and a JS bridge; `WebPageSheet` is the existing WebView precedent.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun ReaderWebView(
	url: String,
	decideNavigation: ReaderNavigationRule,
	cookies: List<Cookie>,
	cacheMode: ReaderCacheMode,
	offlineSource: ReaderOfflineSource,
	onMarkedRead: () -> Unit,
	onStatusChanged: () -> Unit,
	onCaptureBlocked: () -> Deferred<CaptureEnding>,
	claimAutomaticCapture: () -> Boolean,
	onCaptureAvailable: () -> Deferred<CaptureEnding>,
	onClose: () -> Unit,
	/** The account page deleted the account, so the server destroyed every session
	 * and redirected here rather than to the logged-out home — the sheet dismisses
	 * and the app signs itself out instead of rendering marketing chrome in-sheet. */
	onLogout: () -> Unit,
	translations: Translations,
	/** Injected so the composition point wires the live browser and tests inject
	 * their own; there is deliberately no internal default. */
	onOpenExternally: (String) -> Unit,
	/** Reports the page's load lifecycle (start → commit → finish/fail plus live
	 * progress) so the sheet can drive its skeleton and progress bar. The reader page
	 * load is otherwise invisible to the sheet. */
	onLoadPhaseChange: (ReaderLoadPhase) -> Unit,
	onReopenFromStoredCopy: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scope = rememberCoroutineScope()
	var pendingDialog by remember { mutableStateOf<PendingWebDialog?>(null) }
	var pendingFile by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
	val fileLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { chosen ->
		pendingFile?.onReceiveValue(chosen?.let { arrayOf(it) })
		pendingFile = null
	}
	DisposableEffect(Unit) {
		onDispose {
			pendingFile?.onReceiveValue(null)
			pendingFile = null
		}
	}
	var webView by remember { mutableStateOf<WebView?>(null) }
	var canGoBack by remember { mutableStateOf(false) }
	var bookPanelOpen by remember { mutableStateOf(false) }
	val isDark = LocalIsDarkTheme.current

	BackHandler(enabled = bookPanelOpen || canGoBack) {
		val script = ReaderMessageRoute.scriptOnBack(bookPanelOpen)
		if (script == null) webView?.goBack() else webView?.evaluateJavascript(script, null)
	}

	AndroidView(
		modifier = modifier,
		factory = { context ->
			NestedScrollWebView(webContentContext(context, isDark)).apply {
				settings.javaScriptEnabled = true
				// The WebView's cookie and DOM stores are the persistent, app-wide default:
				// state written inside one open must survive to the next one. Two dismissals
				// depend on it — the share hint's localStorage flag, and the changelog
				// banner's cookie, which the reader's own no-JS dismiss form POSTs so an
				// announcement waved away on one article stays away on the next. The
				// session cookie also persists here, but it is re-injected per open (below)
				// and wiped on sign-out.
				settings.domStorageEnabled = true
				settings.userAgentString = AppConfig.WEB_VIEW_USER_AGENT
				settings.cacheMode = when (cacheMode) {
					ReaderCacheMode.PROTOCOL -> WebSettings.LOAD_DEFAULT
					ReaderCacheMode.STORED_COPY_FIRST -> WebSettings.LOAD_CACHE_ELSE_NETWORK
				}
				// Let the sheet's background show through until the page paints, so the
				// moment the skeleton lifts there is no white flash before the first paint.
				setBackgroundColor(Color.TRANSPARENT)

				// A tapped EPUB link reaches here rather than a browser (see
				// ReaderNavigationDecision.Download): the system downloader takes the
				// file into Downloads and posts its own notification, so the reader
				// the user was reading stays open behind it.
				setDownloadListener { downloadUrl, userAgent, contentDisposition, mimeType, _ ->
					enqueueArticleDownload(
						context = context,
						url = downloadUrl,
						userAgent = userAgent,
						contentDisposition = contentDisposition,
						mimeType = mimeType,
					)
				}

				val load = ReaderLoadReporter(
					cacheMode = cacheMode,
					onLoadPhaseChange = onLoadPhaseChange,
					onReopenFromStoredCopy = onReopenFromStoredCopy,
				)
				webViewClient = ReaderNavigationClient(
					load = load,
					readerUrl = url,
					decideNavigation = decideNavigation,
					cacheMode = cacheMode,
					offlineSource = offlineSource,
					onClose = onClose,
					onLogout = onLogout,
					onOpenExternally = onOpenExternally,
					onCanGoBackChange = { canGoBack = it },
					onPageLeft = { bookPanelOpen = false },
				)
				// The progress client is attached before the first navigation starts so the
				// sheet's bar tracks it from zero.
				webChromeClient = ReaderChromeClient(
					load = load,
					translations = translations,
					present = { pendingDialog = it },
					chooseFile = { pageUrl, acceptTypes, callback ->
						if (!UploadFileChooser.accepts(pageUrl, AppConfig.serverBaseUrl, isChoosing = pendingFile != null)) {
							false
						} else {
							pendingFile = callback
							fileLauncher.launch(UploadFileChooser.mimeTypes(acceptTypes))
							true
						}
					},
				)

				// The server's chromeless reader posts the mark-read message itself; the app
				// only registers the bridge and reacts. It injects no script, so it holds no
				// knowledge of the reader front-end's htmx internals.
				val bridge = ReaderBridge(
					scope = scope,
					onMarkedRead = onMarkedRead,
					onStatusChanged = onStatusChanged,
					onBookPanelChange = { bookPanelOpen = it },
					onCaptureBlocked = onCaptureBlocked,
					claimAutomaticCapture = claimAutomaticCapture,
					onCaptureAvailable = onCaptureAvailable,
					dispatchToPage = { script -> evaluateJavascript(script, null) },
					onMainThread = { action -> post { action() } },
				)
				addJavascriptInterface(bridge, bridge.name)

				loadAuthenticated(url, cookies)
				webView = this
			}
		},
		onRelease = { it.destroy() },
	)

	pendingDialog?.let { pending ->
		WebDialogAlert(pending = pending, onAnswered = { pendingDialog = null })
	}
}

/**
 * Injects every prefetched session cookie into the web view's own store before the
 * first navigation, so the reader and its in-reader XHRs are authenticated from the
 * first request. The client forwards whatever the bootstrap set rather than picking
 * one by name, so a server cookie change needs no app release. One function so the
 * ordering is structural: the WebView already exists (it is the receiver) before
 * the cookie store is touched, the cookies are set and flushed, and only then does
 * the navigation start.
 */
private fun WebView.loadAuthenticated(url: String, cookies: List<Cookie>) {
	val store = CookieManager.getInstance()
	for (cookie in cookies) store.setCookie(url, cookie.toString())
	store.flush()
	loadUrl(url)
}

/**
 * Whether the main frame has committed (started painting) and whether the load has
 * already reached a terminal outcome. The first terminal outcome wins: a later
 * navigation on the same view (an in-page link, a back press through the reader's
 * history) must not re-show the skeleton over a good page.
 */
private class ReaderLoadReporter(
	private val cacheMode: ReaderCacheMode,
	private val onLoadPhaseChange: (ReaderLoadPhase) -> Unit,
	private val onReopenFromStoredCopy: () -> Unit,
) {
	private var committed = false
	private var terminal = false

	fun pageStarted() {
		committed = false
		emit(ReaderLoadPhase.Loading)
	}

	fun pageCommitted(progress: Double) {
		committed = true
		emit(ReaderLoad.rendering(progress))
	}

	/** Progress reports (delivered on the main thread) advance the bar. Pre-commit
	 * progress is unreliable — it spikes to 100 and drops back before the main frame
	 * commits — so the bar only tracks it once committed; before that the skeleton
	 * covers the wait. */
	fun progressed(progress: Double) {
		if (!committed) return
		emit(ReaderLoad.rendering(progress))
	}

	fun pageFinished() {
		if (terminal) return
		terminal = true
		onLoadPhaseChange(ReaderLoadPhase.Finished)
	}

	/** A cancellation the reader provokes (a redirect superseding the first
	 * navigation, an external link opened in the browser) is not a page-load
	 * failure, so it neither settles the load nor shows the error view — the
	 * redirected navigation's commit/finish still resolves it. */
	fun pageFailed(errorCode: Int?) {
		if (terminal || !ReaderLoad.isRealFailure(errorCode)) return
		terminal = true
		when (ReaderLoad.recovery(errorCode = errorCode, cacheMode = cacheMode)) {
			ReaderFailureRecovery.REOPEN_FROM_STORED_COPY -> onReopenFromStoredCopy()
			ReaderFailureRecovery.FAIL -> onLoadPhaseChange(ReaderLoadPhase.Failed)
		}
	}

	/** Reports an in-flight phase unless the load already settled. */
	private fun emit(phase: ReaderLoadPhase) {
		if (terminal) return
		onLoadPhaseChange(phase)
	}
}

/** Hands a tapped article file to Android's own downloader, which writes it into
 * the public Downloads collection and posts the completion notification. No
 * storage permission is involved: `DIRECTORY_DOWNLOADS` is the one public location
 * scoped storage leaves open to an app's own writes. */
private fun enqueueArticleDownload(
	context: Context,
	url: String,
	userAgent: String?,
	contentDisposition: String?,
	mimeType: String?,
) {
	val filename = URLUtil.guessFileName(url, contentDisposition, mimeType)
	val request = DownloadManager.Request(Uri.parse(url))
		.setMimeType(mimeType)
		.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
		.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename)
	articleDownloadHeaders(
		url = url,
		userAgent = userAgent,
		cookiesFor = CookieManager.getInstance()::getCookie,
	).forEach { (name, value) -> request.addRequestHeader(name, value) }
	val manager = context.getSystemService(DownloadManager::class.java)
	if (manager == null) {
		Log.e("ReaderDownload", "no DownloadManager on this device")
		return
	}
	manager.enqueue(request)
}

private class ReaderNavigationClient(
	private val load: ReaderLoadReporter,
	private val readerUrl: String,
	private val decideNavigation: ReaderNavigationRule,
	private val cacheMode: ReaderCacheMode,
	private val offlineSource: ReaderOfflineSource,
	private val onClose: () -> Unit,
	private val onLogout: () -> Unit,
	private val onOpenExternally: (String) -> Unit,
	private val onCanGoBackChange: (Boolean) -> Unit,
	private val onPageLeft: () -> Unit,
) : WebViewClient() {
	override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
		val replayed = StoredReaderReplay.of(
			ReaderResourceRequest(url = request.url.toString(), method = request.method, isMainFrame = request.isForMainFrame),
			readerUrl = readerUrl,
			cacheMode = cacheMode,
			source = offlineSource,
		) ?: return null
		return WebResourceResponse(replayed.mimeType, replayed.encoding, 200, "OK", replayed.headers, ByteArrayInputStream(replayed.body))
	}

	override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
		val decision = decideNavigation(request.url.toString(), request.isForMainFrame, request.hasGesture(), request.isRedirect, view.url)
		return when (decision) {
			ReaderNavigationDecision.Allow -> false
			// Not overridden, so the WebView loads it and its DownloadListener
			// receives the attachment instead of a browser taking the user away.
			ReaderNavigationDecision.Download -> false
			ReaderNavigationDecision.Cancel -> true
			ReaderNavigationDecision.Close -> {
				onClose()
				true
			}
			ReaderNavigationDecision.Logout -> {
				// Overridden, so the WebView never tries to resolve the custom scheme.
				onLogout()
				true
			}
			is ReaderNavigationDecision.OpenExternally -> {
				onOpenExternally(decision.url)
				true
			}
		}
	}

	override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
		load.pageStarted()
		onPageLeft()
	}

	override fun onPageCommitVisible(view: WebView, url: String?) {
		// Content is now painting, so the skeleton lifts here — not at
		// `onPageFinished`, which can lag far behind first paint (or never arrive for
		// a hung subresource) and would strand the skeleton over a rendered page.
		load.pageCommitted(view.progress / PROGRESS_SCALE)
	}

	override fun onPageFinished(view: WebView, url: String?) {
		load.pageFinished()
	}

	override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
		if (request.isForMainFrame) load.pageFailed(error.errorCode)
	}

	override fun onReceivedHttpError(
		view: WebView,
		request: WebResourceRequest,
		errorResponse: WebResourceResponse,
	) {
		if (!request.isForMainFrame) return
		if (WebResponsePolicy.decide(errorResponse.statusCode) == WebResponsePolicy.FAIL) {
			view.stopLoading()
			load.pageFailed(errorCode = null)
		}
	}

	override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
		onCanGoBackChange(view.canGoBack())
	}
}

/**
 * Without a WebChromeClient the WebView suppresses JS dialogs and answers `false`,
 * so a server page that gates an action behind `window.confirm()` would silently
 * do nothing in-app. The panel-kind → dialog mapping is the pure, unit-tested
 * `WebDialog`; these hand the native answer straight to the WebView's `JsResult`
 * (exactly once on every path — `WebDialog`'s contract). `prompt()` is
 * deliberately unimplemented: no server page uses it, and the suppressed default
 * (null) is the correct refusal.
 */
private class ReaderChromeClient(
	private val load: ReaderLoadReporter,
	private val translations: Translations,
	private val present: (PendingWebDialog) -> Unit,
	private val chooseFile: (pageUrl: String?, acceptTypes: Array<String>?, callback: ValueCallback<Array<Uri>>) -> Boolean,
) : WebChromeClient() {
	override fun onShowFileChooser(
		webView: WebView,
		filePathCallback: ValueCallback<Array<Uri>>,
		fileChooserParams: FileChooserParams,
	): Boolean = chooseFile(webView.url, fileChooserParams.acceptTypes, filePathCallback)

	override fun onProgressChanged(view: WebView, newProgress: Int) {
		load.progressed(newProgress / PROGRESS_SCALE)
	}

	override fun onJsConfirm(view: WebView, url: String?, message: String, result: JsResult): Boolean {
		presentWebDialog(WebDialog.confirm(message, translations), over = view, present = present) { answer ->
			if (answer) result.confirm() else result.cancel()
		}
		return true
	}

	override fun onJsAlert(view: WebView, url: String?, message: String, result: JsResult): Boolean {
		presentWebDialog(WebDialog.alert(message, translations), over = view, present = present) { result.confirm() }
		return true
	}
}

private const val PROGRESS_SCALE = 100.0

/** A JS dialog awaiting the user's answer, held as state by the composable that
 * hosts the web view so the alert composes inside the sheet presenting it. */
private class PendingWebDialog(val dialog: WebDialog, val answer: (Boolean) -> Unit)

/**
 * Presents a dialog as a native alert over the web view, answering exactly once on
 * every path. The alert is state on the composable hosting the web view, so it is
 * composed inside the sheet that presents the web view — presented from the
 * activity behind the sheet's window it would sit hidden and leave the page's
 * script hanging on an unanswered handler — and it cannot be dismissed by a tap
 * outside or the back button, so the only way out is a choice that answers. A web
 * view with no window (mid-dismissal) answers `unpresentedAnswer` instead of
 * presenting nowhere.
 */
private fun presentWebDialog(
	dialog: WebDialog,
	over: WebView,
	present: (PendingWebDialog) -> Unit,
	answer: (Boolean) -> Unit,
) {
	if (!over.isAttachedToWindow) {
		answer(dialog.unpresentedAnswer)
		return
	}
	present(PendingWebDialog(dialog, answer))
}

@Composable
private fun WebDialogAlert(pending: PendingWebDialog, onAnswered: () -> Unit) {
	AlertDialog(
		onDismissRequest = {},
		properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false),
		text = { Text(text = pending.dialog.message) },
		confirmButton = {
			Row {
				for (choice in pending.dialog.choices) {
					TextButton(
						onClick = {
							onAnswered()
							pending.answer(choice.answer)
						},
						colors = choiceColors(choice.style),
					) {
						Text(text = choice.title)
					}
				}
			}
		},
	)
}

@Composable
private fun choiceColors(style: WebDialog.Choice.Style): ButtonColors =
	when (style) {
		WebDialog.Choice.Style.DESTRUCTIVE ->
			ButtonDefaults.textButtonColors(contentColor = LocalBrandColors.current.errorText)
		WebDialog.Choice.Style.CANCEL, WebDialog.Choice.Style.DEFAULT -> brandTextButtonColors()
	}

/**
 * The native side of the reader's mark-read bridge. The reader's mark-read is an
 * htmx form whose XHR never triggers a navigation, so a WebViewClient can't observe
 * it. Rather than the app injecting a script that sniffs the front-end's htmx
 * events, the server's chromeless reader posts the message itself (the htmx
 * coupling stays on the server that owns htmx); the app only registers this
 * interface and interprets the message. The pure message router is unit-tested;
 * the WebView glue that registers and receives it is left untested (OS boundary).
 */
private class ReaderBridge(
	private val scope: CoroutineScope,
	private val onMarkedRead: () -> Unit,
	private val onStatusChanged: () -> Unit,
	private val onBookPanelChange: (Boolean) -> Unit,
	private val onCaptureBlocked: () -> Deferred<CaptureEnding>,
	private val claimAutomaticCapture: () -> Boolean,
	private val onCaptureAvailable: () -> Deferred<CaptureEnding>,
	private val dispatchToPage: (String) -> Unit,
	private val onMainThread: (() -> Unit) -> Unit,
) {
	/** The one name the interface is registered under; the same name is what the
	 * router checks, so registration and routing cannot drift apart. */
	val name: String = ReaderMessageRoute.BRIDGE_NAME

	private var handled = false
	private var capturing = false

	/** The WebView calls this on its JavaScript thread; the routing runs on the
	 * main thread, where the callbacks and the capture live. */
	@JavascriptInterface
	fun postMessage(json: String) {
		val messageType = messageType(json)
		onMainThread { route(messageType) }
	}

	private fun route(messageType: String?) {
		val route = ReaderMessageRoute.of(
			channelName = name,
			messageType = messageType,
			captureInFlight = capturing,
			alreadyMarkedRead = handled,
		)
		when (route) {
			ReaderMessageRoute.START_CAPTURE -> {
				capturing = true
				announceEnding(onCaptureBlocked())
			}
			ReaderMessageRoute.START_AUTOMATIC_CAPTURE -> {
				if (!claimAutomaticCapture()) return
				dispatchToPage(ReaderMessageRoute.CAPTURE_STARTED_SCRIPT)
				capturing = true
				announceEnding(onCaptureAvailable())
			}
			ReaderMessageRoute.MARK_READ -> {
				handled = true
				onMarkedRead()
			}
			ReaderMessageRoute.RECONCILE_STATUS -> onStatusChanged()
			ReaderMessageRoute.BOOK_PANEL_OPENED -> onBookPanelChange(true)
			ReaderMessageRoute.BOOK_PANEL_CLOSED -> onBookPanelChange(false)
			ReaderMessageRoute.IGNORE -> Unit
		}
	}

	private fun announceEnding(capture: Deferred<CaptureEnding>) {
		scope.launch {
			try {
				ReaderMessageRoute.scriptAfterCapture(capture.await())?.let(dispatchToPage)
			} finally {
				capturing = false
			}
		}
	}

	private fun messageType(json: String): String? {
		val payload = try {
			Json.parseToJsonElement(json)
		} catch (_: SerializationException) {
			return null
		}
		val type = (payload as? JsonObject)?.get("type") as? JsonPrimitive ?: return null
		return if (type.isString) type.content else null
	}
}

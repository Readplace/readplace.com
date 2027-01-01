package com.readplace.android.share

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import com.readplace.android.BuildConfig
import com.readplace.android.R
import com.readplace.android.app.CaptureEnding
import com.readplace.android.app.ReaderNavigation
import com.readplace.android.app.ReaderOfflineSource
import com.readplace.android.app.ReaderSessionMint
import com.readplace.android.app.ReaderSheet
import com.readplace.android.app.HtmlCaptor
import com.readplace.android.app.LocalBrandColors
import com.readplace.android.app.LocalIsDarkTheme
import com.readplace.android.app.MediaUploads
import com.readplace.android.app.PreferenceReaderChoiceStorage
import com.readplace.android.app.ProcessCredentials
import com.readplace.android.app.ReadplaceTheme
import com.readplace.android.app.ResourceTranslations
import com.readplace.android.core.AppConfig
import com.readplace.android.core.DiscoveryHttpCache
import com.readplace.android.core.EphemeralCookieJar
import com.readplace.android.core.NativeCleartextPolicy
import com.readplace.android.core.Readlist
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.ServerMessage
import com.readplace.android.core.ShareTarget
import com.readplace.android.core.SharedArticlesDrop
import com.readplace.android.core.Translations
import com.readplace.android.core.UnseenSave
import com.readplace.android.core.UploadJobStore
import com.readplace.android.core.media.MediaUploadId
import com.readplace.android.media.SharedFileSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import java.time.Clock
import kotlin.time.Duration.Companion.seconds

/**
 * The share target's composition root.
 */
class ShareActivity : ComponentActivity() {
	private val sheet by lazy { ShareSheetState(getString(R.string.share_progress_preparing)) }
	private val translations by lazy { ResourceTranslations(resources) }
	private val hold = ShareSheetHold(holdDuration = 3.seconds)

	private var uploadIds: List<MediaUploadId> = emptyList()

	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		uploadIds = savedInstanceState?.getStringArray(UPLOAD_ID_KEY).orEmpty().map(::MediaUploadId)
		val api = makeApi()
		val saver = makeSaver(api)
		setContent {
			ReadplaceTheme {
				ShareSheet(
					sheet = sheet,
					translations = translations,
					onDismiss = hold::end,
					onEnded = ::finish,
					onDismissFile = ::dismissFile,
					onTryAgain = MediaUploads.of(this).retry::tryAgain,
				)
				sheet.opened?.let { link ->
					ReaderSheet(
						readerUrl = link.url,
						decideNavigation = { url, _, isLinkActivated, _, currentUrl ->
							ReaderNavigation.decide(url = url, isLinkActivated = isLinkActivated, currentUrl = currentUrl)
						},
						mintSession = { mintSession(api, link) },
						offlineSource = { ReaderOfflineSource.Missing },
						onLoadChanged = { _, _ -> },
						reduceMotion = true,
						onMarkedRead = { sheet.opened = null },
						onStatusChanged = {},
						onCaptureBlocked = { CompletableDeferred(CaptureEnding.NotCopied) },
						claimAutomaticCapture = { false },
						onCaptureAvailable = { CompletableDeferred(CaptureEnding.NotCopied) },
						onClose = { sheet.opened = null },
						onLogout = { hold.end() },
						onOpenExternally = ::openExternal,
						translations = translations,
					)
				}
			}
		}
		lifecycleScope.launch { runJourney(saver) }
	}

	override fun onSaveInstanceState(outState: Bundle) {
		super.onSaveInstanceState(outState)
		outState.putStringArray(UPLOAD_ID_KEY, uploadIds.map { it.raw }.toTypedArray())
	}

	private suspend fun followFile(start: SharedFileStart) {
		uploadIds = when (start) {
			is SharedFileStart.Scheduled -> listOf(start.id)
			is SharedFileStart.Several -> start.ids
			else -> emptyList()
		}
		val store = MediaUploads.of(this).store
		val following = lifecycleScope.launch {
			store.snapshots.collect { snapshot -> show(SharedFileView.of(start, snapshot, translations)) }
		}
		sheet.canDismiss = true
		hold.untilSettledAndRead(Job().apply { complete() })
		following.cancel()
		sheet.ended = true
	}

	private fun dismissFile(id: MediaUploadId) {
		val store = MediaUploads.of(this).store
		if (uploadIds.all { it == id || store.get(it) == null }) hold.end()
		store.delete(id)
	}

	private fun show(view: SharedFileView) {
		val item = (view as? SharedFileView.Ended)?.item
		sheet.related = ShareRelatedLink.first(listOfNotNull(item), AppConfig.serverBaseUrl, session = null)
		if (sheet.related != null || (view as? SharedFileView.Several)?.offersItem == true) hold.waitsForDismissal = true
		sheet.file = view
	}

	private suspend fun mintSession(api: ReadplaceApi, link: ShareRelatedLink): ReaderSessionMint =
		try {
			val session = if (sheet.file == null) link.session else api.loadReadlist().action(named = "create-session")
			ReaderSessionMint.Minted(api.bootstrapSession(session))
		} catch (cancelled: CancellationException) {
			throw cancelled
		} catch (_: Exception) {
			ReaderSessionMint.Failed
		}

	private fun openExternal(url: String) {
		val target = Uri.parse(url)
		if (target.scheme != "https" && target.scheme != "http") return
		try {
			startActivity(Intent(Intent.ACTION_VIEW, target))
		} catch (_: ActivityNotFoundException) {
			Toast.makeText(this, R.string.share_browser_unavailable, Toast.LENGTH_LONG).show()
		}
	}

	private fun makeApi(): ReadplaceApi {
		val credentials = ProcessCredentials.of(this)
		val http = OkHttpClient.Builder()
			.addNetworkInterceptor(NativeCleartextPolicy.forEnvironment(AppConfig.serverEnvironment))
			.cookieJar(EphemeralCookieJar())
			.cache(DiscoveryHttpCache(cacheDir).cache)
			.build()
		val nativeUserAgent = AppConfig.nativeUserAgent(BuildConfig.VERSION_CODE, Build.VERSION.RELEASE)
		return ReadplaceApi(
			baseUrl = AppConfig.serverBaseUrl,
			client = http,
			oauth = credentials.oauth,
			nativeUserAgent = nativeUserAgent,
			requestLanguage = { applicationContext.getString(R.string.request_language) },
			ioDispatcher = Dispatchers.IO,
		)
	}

	private fun makeSaver(api: ReadplaceApi): SaveSharedPage {
		val credentials = ProcessCredentials.of(this)
		val shareTarget = ShareTarget(
			PreferenceReaderChoiceStorage(
				getSharedPreferences(PreferenceReaderChoiceStorage.PREFERENCES_NAME, Context.MODE_PRIVATE),
			),
		)
		return SaveSharedPage(
			store = credentials.store,
			api = api,
			oauth = credentials.oauth,
			captor = HtmlCaptor(this) { findViewById(android.R.id.content) },
			jobs = UploadJobStore(filesDir, Dispatchers.IO),
			unseenSave = UnseenSave(filesDir),
			shareTarget = shareTarget,
			readlistChooser = ReadlistChooser { drops -> chooseReadlists(drops) },
			clock = Clock.systemUTC(),
			translations = translations,
		)
	}

	/** Presents the destination chooser and suspends until the reader taps Done —
	 * the save journey awaits this before sending the save. If the share is dismissed
	 * mid-choice the awaiting coroutine is cancelled, which the journey treats as a
	 * cancellation, not an empty answer. */
	private suspend fun chooseReadlists(drops: List<SharedArticlesDrop>): Set<Readlist> {
		val answer = CompletableDeferred<Set<Readlist>>()
		sheet.chooserAnswer = answer
		sheet.chooserDrops = drops
		try {
			return answer.await()
		} finally {
			sheet.chooserDrops = emptyList()
			sheet.chooserAnswer = null
		}
	}

	private suspend fun runJourney(saver: SaveSharedPage) {
		if (uploadIds.isNotEmpty()) return followFile(MediaUploads.of(this).starter.reattach(uploadIds))
		sheet.status = getString(R.string.share_progress_saving)
		val reader = ShareIntentReader(contentResolver, SharedFileSource(this)::facts)
		val shared = withContext(Dispatchers.IO) { ShareExtractor.extract(reader.read(intent)) }
		shared?.mediaFiles?.takeIf { it.isNotEmpty() }?.let { files ->
			sheet.status = getString(R.string.share_file_checking)
			return followFile(MediaUploads.of(this).starter.start(files))
		}

		val sharedPdf = shared?.pdf?.let { pdf ->
			suspend { pdf.bytes(maxBytes = ReadplaceApi.DEFAULT_MAX_EXTERNAL_CONTENT_BYTES) }
		}
		val settled = lifecycleScope.launch {
			val outcome = saver.run(
				url = shared?.url,
				fallbackTitle = shared?.title,
				sharedPdf = sharedPdf,
				onNotice = { messages -> sheet.notice = messages },
				onSaved = {
					// The server has answered and the link is on it, so leaving now
					// costs nothing the reader was promised.
					sheet.canDismiss = true
				},
				onRelated = { sheet.related = it },
				onStillSaving = { sheet.status = getString(R.string.share_progress_still_saving) },
			)
			hold.waitsForDismissal = sheet.related != null
			sheet.outcome = outcome
			sheet.canDismiss = true
		}
		hold.untilSettledAndRead(settled)
		sheet.ended = true
	}
}

private const val UPLOAD_ID_KEY = "com.readplace.android.share.UPLOAD_ID"

internal class ShareSheetState(initialStatus: String) {
	var status by mutableStateOf(initialStatus)
	var notice by mutableStateOf<List<ServerMessage>>(emptyList())
	var outcome by mutableStateOf<SaveSharedOutcome?>(null)
	var file by mutableStateOf<SharedFileView?>(null)

	var related by mutableStateOf<ShareRelatedLink?>(null)
	var opened by mutableStateOf<ShareRelatedLink?>(null)
	var canDismiss by mutableStateOf(false)
	var ended by mutableStateOf(false)

	/** The destination chooser's rows while it is up (empty when it is not), and the
	 * awaited answer Done completes. The answer is a plain field, not Compose state —
	 * only the composable's Done handler resumes it. */
	var chooserDrops by mutableStateOf<List<SharedArticlesDrop>>(emptyList())
	var chooserAnswer: CompletableDeferred<Set<Readlist>>? = null
}

@Composable
internal fun ShareSheet(
	sheet: ShareSheetState,
	translations: Translations,
	onDismiss: () -> Unit,
	onEnded: () -> Unit,
	onDismissFile: (MediaUploadId) -> Unit,
	onTryAgain: (MediaUploadId) -> Unit,
) {
	val brand = LocalBrandColors.current
	val haptics = LocalHapticFeedback.current
	val file = sheet.file
	val status = sheet.outcome?.let { ShareStatusPresentation.of(it, translations) }
		?: (file as? SharedFileView.Ended)?.status

	BackHandler { if (sheet.canDismiss) onDismiss() }

	Box(
		modifier = Modifier
			.fillMaxSize()
			.clickable(
				interactionSource = remember { MutableInteractionSource() },
				indication = null,
				enabled = sheet.canDismiss,
				onClick = onDismiss,
			),
		contentAlignment = Alignment.Center,
	) {
		val chooserDrops = sheet.chooserDrops
		if (chooserDrops.isNotEmpty()) {
			ReadlistChooserCard(
				drops = chooserDrops,
				onDone = { ticked -> sheet.chooserAnswer?.complete(ticked) },
			)
			return@Box
		}
		Surface(
			modifier = Modifier
				.width(if (file is SharedFileView.Several) 340.dp else 260.dp)
				// The card is the sheet's content, not its backdrop: a tap that lands on
				// it is not a request to leave.
				.pointerInput(Unit) { detectTapGestures {} },
			shape = RoundedCornerShape(16.dp),
			color = MaterialTheme.colorScheme.surface,
		) {
			Column(
				modifier = Modifier.verticalScroll(rememberScrollState())
					.padding(horizontal = if (file is SharedFileView.Several) 4.dp else 24.dp, vertical = 28.dp),
				horizontalAlignment = Alignment.CenterHorizontally,
				verticalArrangement = Arrangement.spacedBy(16.dp),
			) {
				if (file is SharedFileView.Uploading) {
					MediaSendCard(file)
					return@Column
				}
				if (file is SharedFileView.Several) {
					SeveralFilesCard(
						several = file,
						onDismiss = onDismissFile,
						onTryAgain = onTryAgain,
						onDone = onDismiss,
						onOpen = { sheet.opened = ShareRelatedLink.first(listOf(it), AppConfig.serverBaseUrl, session = null) },
					)
					return@Column
				}
				if (status == null) {
					CircularProgressIndicator(
						modifier = Modifier.size(44.dp),
						color = MaterialTheme.colorScheme.onSurfaceVariant,
					)
				} else {
					Icon(
						imageVector = ShareStatusGlyph.of(status.icon),
						contentDescription = null,
						tint = shareGlyphTint(status.tone, brand, LocalIsDarkTheme.current),
						modifier = Modifier.size(44.dp),
					)
				}

				// The title and its caption sit as a tight pair (a 4dp gap), set apart from
				// the icon and spinner by the outer column's larger spacing.
				Column(
					horizontalAlignment = Alignment.CenterHorizontally,
					verticalArrangement = Arrangement.spacedBy(4.dp),
				) {
					Text(
						text = status?.message ?: sheet.status,
						style = MaterialTheme.typography.titleMedium,
						textAlign = TextAlign.Center,
						modifier = if (file is SharedFileView.Ended) {
							Modifier.semantics { liveRegion = LiveRegionMode.Polite }
						} else {
							Modifier
						},
					)
					// A secondary caption below the title, in the app's footnote/secondary
					// house style.
					val caption = when (status) {
						null -> sheet.notice.joinToString("\n") { it.plainText }
						else -> status.subtitle
					}
					if (!caption.isNullOrEmpty()) {
						Text(
							text = caption,
							style = MaterialTheme.typography.bodySmall,
							color = MaterialTheme.colorScheme.onSurfaceVariant,
							textAlign = TextAlign.Center,
						)
					}
				}
				val related = sheet.related
				if (status != null && related != null) {
					Column(horizontalAlignment = Alignment.CenterHorizontally) {
						Button(onClick = { sheet.opened = related }, modifier = Modifier.heightIn(min = 48.dp)) {
							Text(related.title)
						}
						TextButton(onClick = onDismiss) { Text(stringResource(R.string.share_done)) }
					}
				}
			}
		}
	}

	LaunchedEffect(status) {
		if (status?.tone == ShareStatusTone.SUCCESS) haptics.performHapticFeedback(HapticFeedbackType.Confirm)
	}
	LaunchedEffect(sheet.ended) {
		if (sheet.ended) onEnded()
	}
}

/**
 * The destination chooser shown once during a first share: mainline is locked and
 * checked (every save drops there), extras start unchecked. Done reports the ticked
 * extras — even none — as the reader's complete answer; there is no cancel control,
 * so leaving the share cancels the awaiting save rather than answering it empty.
 */
@Composable
private fun ReadlistChooserCard(
	drops: List<SharedArticlesDrop>,
	onDone: (Set<Readlist>) -> Unit,
) {
	val ticked = remember { mutableStateListOf<Readlist>() }
	Surface(
		modifier = Modifier
			.width(340.dp)
			.pointerInput(Unit) { detectTapGestures {} },
		shape = RoundedCornerShape(16.dp),
		color = MaterialTheme.colorScheme.surface,
	) {
		Column(
			modifier = Modifier.padding(24.dp),
			horizontalAlignment = Alignment.CenterHorizontally,
			verticalArrangement = Arrangement.spacedBy(16.dp),
		) {
			Column(
				horizontalAlignment = Alignment.CenterHorizontally,
				verticalArrangement = Arrangement.spacedBy(4.dp),
			) {
				Text(
					text = stringResource(R.string.share_chooser_title),
					style = MaterialTheme.typography.titleMedium,
					textAlign = TextAlign.Center,
				)
				Text(
					text = stringResource(R.string.share_chooser_caption),
					style = MaterialTheme.typography.bodySmall,
					color = MaterialTheme.colorScheme.onSurfaceVariant,
					textAlign = TextAlign.Center,
				)
			}
			Column(
				modifier = Modifier
					.weight(1f, fill = false)
					.heightIn(max = 320.dp)
					.verticalScroll(rememberScrollState()),
				verticalArrangement = Arrangement.spacedBy(8.dp),
			) {
				for (drop in drops) {
					val choice = drop.choice
					ChooserRow(
						drop = drop,
						isTicked = choice == null || ticked.contains(choice),
						onTap = {
							if (choice != null) {
								if (ticked.contains(choice)) ticked.remove(choice) else ticked.add(choice)
							}
						},
					)
				}
			}
			Button(onClick = { onDone(ticked.toSet()) }) {
				Text(text = stringResource(R.string.share_done))
			}
		}
	}
}

@Composable
private fun ChooserRow(
	drop: SharedArticlesDrop,
	isTicked: Boolean,
	onTap: () -> Unit,
) {
	val brand = LocalBrandColors.current
	val locked = drop.choice == null
	val boxTint = if (isTicked) brand.success else brand.textSecondary
	val base = Modifier
		.fillMaxWidth()
		.clip(RoundedCornerShape(10.dp))
		.background(brand.surfaceSubtle)
	Row(
		modifier = (if (locked) base else base.clickable(onClick = onTap))
			.semantics(mergeDescendants = true) { selected = isTicked }
			.heightIn(min = 48.dp)
			.padding(horizontal = 12.dp, vertical = 10.dp),
		verticalAlignment = Alignment.CenterVertically,
		horizontalArrangement = Arrangement.spacedBy(10.dp),
	) {
		Icon(
			imageVector = if (isTicked) ChooserGlyph.CHECK_BOX else ChooserGlyph.CHECK_BOX_BLANK,
			contentDescription = null,
			tint = boxTint,
			modifier = Modifier.size(18.dp),
		)
		Text(
			text = drop.label,
			style = MaterialTheme.typography.bodyMedium,
			color = if (isTicked) brand.textPrimary else brand.textSecondary,
			modifier = Modifier.weight(1f),
		)
		if (locked) {
			Icon(
				imageVector = ChooserGlyph.LOCK,
				contentDescription = null,
				tint = brand.textSecondary,
				modifier = Modifier.size(14.dp),
			)
		}
	}
}

private object ChooserGlyph {
	val CHECK_BOX: ImageVector = build(
		name = "CheckBox",
		pathData = "M19 3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.11 0 2-.9 2-2V5c0-1.1-.89-2-2-2zm-9 " +
			"14l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z",
	)
	val CHECK_BOX_BLANK: ImageVector = build(
		name = "CheckBoxBlank",
		pathData = "M19 5v14H5V5h14m0-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z",
	)
	val LOCK: ImageVector = build(
		name = "Lock",
		pathData = "M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 " +
			"0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 " +
			"1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z",
	)

	private fun build(name: String, pathData: String): ImageVector =
		ImageVector.Builder(
			name = name,
			defaultWidth = 24.dp,
			defaultHeight = 24.dp,
			viewportWidth = 24f,
			viewportHeight = 24f,
		).addPath(
			pathData = PathParser().parsePathString(pathData).toNodes(),
			fill = SolidColor(Color.Black),
		).build()
}

private object ShareStatusGlyph {
	fun of(icon: ShareStatusIcon): ImageVector = when (icon) {
		ShareStatusIcon.CHECKMARK -> CHECKMARK
		ShareStatusIcon.PERSON_ALERT -> PERSON_ALERT
		ShareStatusIcon.WARNING_TRIANGLE -> WARNING_TRIANGLE
		ShareStatusIcon.LINK -> LINK
		ShareStatusIcon.LOCK -> LOCK
	}

	private val CHECKMARK: ImageVector = materialGlyph(
		name = "CheckmarkCircleFill",
		pathData = "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 " +
			"1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z",
	)

	private val PERSON_ALERT: ImageVector = materialGlyph(
		name = "PersonCircle",
		pathData = "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 " +
			"1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2c-2.5 0-4.71-1.28-6-3.22.03-1.99 " +
			"4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08-1.29 1.94-3.5 3.22-6 3.22z",
	)

	private val WARNING_TRIANGLE: ImageVector = materialGlyph(
		name = "WarningTriangleFill",
		pathData = "M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z",
	)

	private val LINK: ImageVector = materialGlyph(
		name = "Link",
		pathData = "M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 " +
			"0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 " +
			"3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z",
	)

	private val LOCK: ImageVector = materialGlyph(
		name = "LockFill",
		pathData = "M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 " +
			"0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 " +
			"1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z",
	)

	private fun materialGlyph(name: String, pathData: String): ImageVector =
		ImageVector.Builder(
			name = name,
			defaultWidth = 24.dp,
			defaultHeight = 24.dp,
			viewportWidth = 24f,
			viewportHeight = 24f,
		).addPath(
			pathData = PathParser().parsePathString(pathData).toNodes(),
			fill = SolidColor(Color.Black),
		).build()
}

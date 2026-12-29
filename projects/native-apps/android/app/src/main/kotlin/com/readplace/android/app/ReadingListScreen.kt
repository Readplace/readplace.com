@file:OptIn(ExperimentalMaterial3Api::class)

package com.readplace.android.app

import android.animation.ValueAnimator
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import com.readplace.android.R
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.readplace.android.core.Affordance
import com.readplace.android.core.AppConfig
import com.readplace.android.core.Article
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.Readlist
import com.readplace.android.core.ReadlistTab
import com.readplace.android.core.ServerMessage
import com.readplace.android.core.SharedArticlesDrop
import com.readplace.android.core.SharedArticlesDropPresentation
import com.readplace.android.core.SirenAction
import com.readplace.android.core.SirenLink
import com.readplace.android.core.SortChoice
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Clock
import java.time.Instant
import java.time.ZoneId

/**
 * A destructive affordance awaiting confirmation. A destructive control (e.g.
 * `delete`) is irreversible, so it routes here for an explicit confirm before the
 * invoke fires, rather than acting on the tap.
 */
private data class PendingDestructive(
	val label: String,
	val action: SirenAction,
)

@Composable
internal fun ReadlistHeader(label: String?, description: String?, hint: ReadlistHintContent?, onOpen: (String) -> Unit) {
	label?.let { name ->
		Text(
			text = name,
			style = MaterialTheme.typography.headlineMedium,
			color = LocalBrandColors.current.textPrimary,
			maxLines = 2,
			overflow = TextOverflow.Ellipsis,
			modifier = Modifier
				.padding(start = GUTTER, end = GUTTER, top = 8.dp)
				.semantics { heading() },
		)
	}
	description?.let { text ->
		Text(
			text = text,
			style = MaterialTheme.typography.bodyMedium,
			color = LocalBrandColors.current.textSecondary,
			modifier = Modifier.padding(start = GUTTER, end = GUTTER, top = 4.dp),
		)
	}
	hint?.let { ReadlistHint(hint = it, onOpen = onOpen) }
	Spacer(modifier = Modifier.height(12.dp))
}

@Composable
internal fun ReadlistHint(hint: ReadlistHintContent, onOpen: (String) -> Unit) {
	val labelInset = ButtonDefaults.TextButtonContentPadding.calculateStartPadding(LocalLayoutDirection.current)
	Text(
		text = hint.text,
		style = MaterialTheme.typography.bodySmall,
		color = LocalBrandColors.current.textSecondary,
		modifier = Modifier.padding(start = GUTTER, end = GUTTER, top = 4.dp),
	)
	TextButton(
		onClick = { onOpen(hint.url) },
		colors = brandTextButtonColors(),
		modifier = Modifier.padding(start = GUTTER - labelInset),
	) { Text(text = hint.linkLabel) }
}

@Composable
fun ReadingListScreen(
	viewModel: ReadingListViewModel,
	now: Instant,
	onSignOut: () -> Unit,
	onForcedLogout: () -> Unit,
	onOpenExternally: (String) -> Unit,
	onPickFiles: () -> Unit,
	isForeground: Boolean,
	translations: Translations,
) {
	val state by viewModel.state.collectAsState(Dispatchers.Main.immediate)
	val keyboard = LocalSoftwareKeyboardController.current
	val scope = rememberCoroutineScope()
	val tickingNow by produceState(initialValue = now, key1 = now) {
		while (true) {
			delay(60_000)
			value = Instant.now()
		}
	}
	val clock = remember(tickingNow) { Clock.fixed(tickingNow, ZoneId.systemDefault()) }
	val context = LocalContext.current
	val reduceMotion = remember {
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
			!ValueAnimator.areAnimatorsEnabled()
		} else {
			Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
		}
	}

	var showingAddInstructions by remember { mutableStateOf(false) }
	var pendingDestructive by remember { mutableStateOf<PendingDestructive?>(null) }
	val listState = rememberLazyListState()
	var isRefreshing by remember { mutableStateOf(false) }
	var dropExplanation by remember { mutableStateOf<String?>(null) }

	DisposableEffect(viewModel) {
		onDispose { viewModel.handleBackground() }
	}

	LaunchedEffect(Unit) {
		viewModel.offerInterruptedDownload()
		viewModel.loadIfNeeded()
		viewModel.drainStagedUploads()
	}

	// Every return to the foreground re-reads, including transient dips (the
	// notification shade, a permission prompt): a share sheet can land a save
	// without the activity ever stopping, and the deliberate trade is a cheap
	// shallow re-read over a stale list.
	LaunchedEffect(isForeground) {
		if (!isForeground) {
			viewModel.handleBackground()
			return@LaunchedEffect
		}
		launch { viewModel.handleForeground() }
		launch { viewModel.drainStagedUploads() }
	}

	LaunchedEffect(state.acceptedReplacements) {
		if (state.acceptedReplacements > 0) listState.scrollToItem(0)
	}

	ListPlace(listState = listState, restored = state.restoredScroll, onRestored = viewModel::placeRestored, onMoved = viewModel::placeMoved)

	/**
	 * Routes a tapped collection control to the side effect its advertised
	 * invocation calls for. The decision itself is pure (`ToolbarRoute.route`),
	 * including which sheet a control presents; this only performs the resulting
	 * effect, so the routing is unit-testable without a view.
	 */
	fun dispatch(affordance: Affordance) {
		when (val route = ToolbarRoute.route(affordance)) {
			ToolbarRoute.PresentAddLinksHelp -> showingAddInstructions = true
			is ToolbarRoute.Open -> viewModel.open(route.link)
			is ToolbarRoute.Invoke ->
				// A destructive collection control is irreversible, so route it through
				// the same confirmation the row controls use — keyed on `isDestructive`,
				// never on the action name — and only invoke once the user confirms. The
				// confirm gate lives here rather than in `ToolbarRoute.route` so routing
				// stays name-agnostic.
				if (affordance.presentation.isDestructive) {
					pendingDestructive = PendingDestructive(affordance.label, route.action)
				} else {
					scope.launch { viewModel.invoke(route.action) }
				}
		}
	}

	/**
	 * Routes an item control to its effect: a navigable link opens in the web view
	 * (the same effect the toolbar gives a link), a destructive action awaits an
	 * explicit confirmation (its invoke is irreversible), and any other action
	 * invokes immediately through the view model's generic invoker. Which actions
	 * are destructive is a client-side presentation decision, not a name check. Every
	 * rendered item control resolves to an effect — a link-only affordance is opened,
	 * not silently dropped.
	 */
	fun activate(affordance: Affordance) {
		when (val route = ItemRoute.route(affordance)) {
			is ItemRoute.Open -> viewModel.open(route.link)
			is ItemRoute.ConfirmDestructive ->
				pendingDestructive = PendingDestructive(affordance.label, route.action)
			is ItemRoute.Invoke -> scope.launch { viewModel.invoke(route.action) }
		}
	}

	/**
	 * Performs a confirmed destructive affordance through the same generic invoker a
	 * row or collection control uses; the server's post-action collection is what
	 * reconciles the list.
	 */
	fun confirmDestructive(pending: PendingDestructive) {
		pendingDestructive = null
		scope.launch { viewModel.invoke(pending.action) }
	}

	Scaffold(
		topBar = {
			TopAppBar(
				title = {},
				navigationIcon = {
					TextButton(onClick = onSignOut, colors = brandTextButtonColors()) { Text(text = stringResource(R.string.readlist_sign_out)) }
				},
				actions = {
					if (state.offersReadlistSwitching) {
						ReadlistSwitcher(
							menu = state.readlistMenu,
							setHomeTitle = state.setHomeAction?.title,
							onSetHome = { state.setHomeAction?.let { action -> scope.launch { viewModel.invoke(action) } } },
							onSelect = { item -> scope.launch { viewModel.select(identity = item.identity, href = item.href) } },
						)
					}
					if (state.offlineDownloadHref != null) {
						IconButton(onClick = viewModel::downloadUnreadOffline, enabled = state.offlineDownload == null) {
							Icon(imageVector = Glyph.DOWNLOAD_CIRCLE, contentDescription = stringResource(R.string.offline_download_button))
						}
					}
					for (affordance in state.collectionAffordances) {
						ToolbarControl(affordance = affordance, onTap = { dispatch(affordance) })
					}
				},
			)
		},
	) { insets ->
		Box(
			modifier = Modifier
				.fillMaxSize()
				.padding(insets),
		) {
			Column(
				modifier = Modifier
					.fillMaxHeight()
					.contentMeasure(ContentMeasure.READING, gutter = GUTTER)
					.align(Alignment.TopCenter),
			) {
				ReadlistHeader(
					label = state.currentReadlistLabel,
					description = state.currentReadlistDescription,
					hint = state.readlistHint,
					onOpen = onOpenExternally,
				)
				if (state.tabs.isNotEmpty()) {
					TabStrip(
						tabs = state.tabs,
						selectedHref = state.selectedTabHref,
						onSelect = { href -> scope.launch { viewModel.selectTab(href) } },
					)
				}
				val searchField: (@Composable (Modifier) -> Unit)? = SearchControl.of(state)?.let { search ->
					{ placed ->
						ReadlistSearchField(
							search = search,
							onType = viewModel::typeSearch,
							onSubmit = {
								keyboard?.hide()
								scope.launch { viewModel.submitSearch() }
							},
							onClearText = { scope.launch { viewModel.clearSearchText() } },
							modifier = placed,
						)
					}
				}
				val filtersButton: (@Composable (Modifier) -> Unit)? = FiltersControl.of(state, translations)?.let { filters ->
					{ placed ->
						FiltersButton(
							filters = filters,
							onOpen = {
								keyboard?.hide()
								viewModel.openFilters()
							},
							modifier = placed,
						)
					}
				}
				if (searchField != null || filtersButton != null) FindArticlesRow(search = searchField, filters = filtersButton)
				val body = ListBody.of(state)
				val clear = ClearControl.of(state)
				val onClear: () -> Unit = { scope.launch { viewModel.clearResults() } }
				if (clear != null && body !is ListBody.NoMatch) {
					Box(modifier = Modifier.padding(horizontal = GUTTER)) { ClearResultsLink(clear = clear, onClear = onClear) }
				}
				// Above the list (empty or not): the drop row shows only on the landing
				// tab of a switchable, current readlist, so a shared article's destination
				// is offered where it would actually arrive.
				state.sharedArticlesDrop?.let { drop ->
					SharedArticlesDropRow(
						drop = drop,
						translations = translations,
						onToggle = viewModel::toggleSharedArticlesDrop,
						onExplain = { explained ->
							SharedArticlesDropPresentation.explanation(explained, translations)?.let { dropExplanation = it }
						},
					)
				}
				state.offlineDownloadStatus?.let { status ->
					OfflineDownloadRow(
						status = status,
						translations = translations,
						onDismiss = viewModel::closeOfflineDownload,
						onContinue = viewModel::downloadUnreadOffline,
					)
				}
				MediaUploadRows(
					lines = state.mediaUploads,
					onDismiss = viewModel::dismissUpload,
					onTryAgain = viewModel::tryUploadAgain,
					onOpen = viewModel::openUploadedItem,
				)
				PullToRefreshBox(
					isRefreshing = isRefreshing,
					onRefresh = {
						scope.launch {
							isRefreshing = true
							try {
								viewModel.refresh()
							} finally {
								isRefreshing = false
							}
						}
					},
					modifier = Modifier
						.fillMaxWidth()
						.weight(1f),
				) {
					when (body) {
						is ListBody.NoMatch -> NoMatches(title = body.title, clear = clear, onClear = onClear)
						ListBody.Loading -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
						ListBody.Empty -> CentredScroll { EmptyState(isOffline = state.isOffline, translations = translations) }
						ListBody.Articles -> ArticleList(
							state = state,
							clock = clock,
							onOpen = viewModel::openReader,
							onOpenOriginal = onOpenExternally,
							onRecover = viewModel::openUploadRecovery,
							onActivate = ::activate,
							onSort = { choice -> scope.launch { viewModel.selectSort(choice) } },
							onLoadMore = viewModel::loadMore,
							translations = translations,
							listState = listState,
						)
					}
				}
			}

			val messages = state.messages
			val errorText = state.errorText
			val offlineDownloadFailureText = state.offlineDownloadFailureText
			val warningText = state.warningText
			val bottom = Modifier.align(Alignment.BottomCenter).contentMeasure(ContentMeasure.READING, gutter = GUTTER)
			state.homeStatus?.let {
				Text(text = it, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
			}
			Box(
				modifier = Modifier
					.size(1.dp)
					.semantics {
						contentDescription = state.replacementAnnouncement.orEmpty()
						liveRegion = LiveRegionMode.Polite
					},
			)
			if (messages.isNotEmpty()) {
				Banner(
					text = messages.joinToString(separator = "\n") { it.plainText },
					tone = if (messages.any { it.kind == ServerMessage.Kind.ERROR }) BannerTone.ERROR else BannerTone.WARNING,
					onDismiss = viewModel::dismissMessages,
					modifier = bottom,
				)
			} else if (state.replacementFailure != null) {
				ReplacementFailureBanner(
					onTryAgain = { scope.launch { viewModel.retryReplacement() } },
					onDismiss = viewModel::dismissReplacementFailure,
					modifier = bottom,
				)
			} else if (errorText != null) {
				Banner(
					text = errorText,
					tone = BannerTone.ofError(errorText, translations),
					onDismiss = viewModel::dismissError,
					modifier = bottom,
				)
			} else if (offlineDownloadFailureText != null) {
				Banner(
					text = offlineDownloadFailureText,
					tone = BannerTone.ofError(offlineDownloadFailureText, translations),
					onDismiss = viewModel::dismissOfflineDownloadFailure,
					modifier = bottom,
				)
			} else if (warningText != null) {
				Banner(
					text = warningText,
					tone = BannerTone.WARNING,
					onDismiss = viewModel::dismissWarning,
					modifier = bottom,
				)
			}
		}
	}

	state.readerPresentation?.let { presentation ->
		key(presentation.id) {
			ReaderSheet(
				readerUrl = presentation.readerUrl,
				decideNavigation = presentation::decideNavigation,
				translations = translations,
				mintSession = viewModel::mintReaderSession,
				offlineSource = { viewModel.offlineSource(presentation.readerUrl) },
				onLoadChanged = { phase, cacheMode -> viewModel.readerLoadChanged(presentation, phase, cacheMode) },
				reduceMotion = reduceMotion,
				onMarkedRead = {
					scope.launch { viewModel.readerStatusChanged() }
					viewModel.closeReader()
				},
				onStatusChanged = {
					scope.launch { viewModel.readerStatusChanged() }
				},
				onCaptureBlocked = {
					scope.async(start = CoroutineStart.UNDISPATCHED) { viewModel.captureBlockedArticle() }
				},
				claimAutomaticCapture = viewModel::claimAutomaticCapture,
				onCaptureAvailable = {
					scope.async(start = CoroutineStart.UNDISPATCHED) { viewModel.captureArticleAutomatically() }
				},
				// The close path carries the probe: the sheet routes every dismissal —
				// including an interactive swipe-down or back press that never touches a
				// control — through it, so a session killed inside the sheet (the account
				// page's delete-account flow) is always discovered on close.
				onClose = {
					viewModel.closeReader()
					scope.launch { viewModel.handleWebSheetDismissal() }
				},
				// The account is gone, so a server-side revoke would only 401: drop the
				// local credentials instead (a forced logout), which — unlike a deliberate
				// Sign out — keeps the reader's readlist/share choices. The dismissal probe
				// may still fire and is idempotent — it 401s on the dead session and funnels
				// into this same local sign-out.
				onLogout = {
					viewModel.closeReader()
					onForcedLogout()
				},
				onOpenExternally = onOpenExternally,
			)
		}
	}

	state.filterDraft?.let { draft ->
		ReadlistFilterSheet(
			draft = draft,
			clearTitle = state.findArticles?.clearFilters?.title,
			canApply = state.canReplaceList,
			onDismiss = viewModel::closeFilters,
			onToggle = viewModel::toggleFilter,
			onClear = { scope.launch { viewModel.clearFilters() } },
			onApply = { scope.launch { viewModel.applyFilters(draft) } },
		)
	}

	if (showingAddInstructions) {
		AddLinkInstructionsSheet(
			onDismiss = { showingAddInstructions = false },
			onUploadFile = onPickFiles.takeIf { state.offersFileUpload },
		)
	}

	pendingDestructive?.let { pending ->
		AlertDialog(
			onDismissRequest = { pendingDestructive = null },
			title = { Text(text = pending.label) },
			text = { Text(text = stringResource(R.string.readlist_pending_irreversible)) },
			confirmButton = {
				TextButton(
					onClick = { confirmDestructive(pending) },
					colors = ButtonDefaults.textButtonColors(contentColor = LocalBrandColors.current.errorText),
				) {
					Text(text = pending.label)
				}
			},
			dismissButton = {
				TextButton(onClick = { pendingDestructive = null }, colors = brandTextButtonColors()) {
					Text(text = stringResource(R.string.readlist_pending_cancel))
				}
			},
		)
	}

	dropExplanation?.let { explanation ->
		AlertDialog(
			onDismissRequest = { dropExplanation = null },
			text = { Text(text = explanation) },
			confirmButton = {
				TextButton(onClick = { dropExplanation = null }, colors = brandTextButtonColors()) { Text(text = stringResource(R.string.readlist_notice_ok)) }
			},
		)
	}
}

/**
 * The shared-articles-drop row above the list: a locked, checked mainline the
 * reader taps to read why it is fixed, or a toggleable extra readlist. Viewing the
 * list or reading the explanation does not itself answer the share question — only
 * ticking an extra does.
 */
@Composable
internal fun SharedArticlesDropRow(
	drop: SharedArticlesDrop,
	translations: Translations,
	onToggle: (Readlist) -> Unit,
	onExplain: (SharedArticlesDrop) -> Unit,
) {
	val brand = LocalBrandColors.current
	val boxTint = if (drop.showsTick) brand.success else brand.textSecondary
	val titleTint = if (drop.showsTick) brand.textPrimary else brand.textSecondary
	Row(
		modifier = Modifier
			.padding(horizontal = 16.dp, vertical = 8.dp)
			.fillMaxWidth()
			.clip(RoundedCornerShape(10.dp))
			.background(brand.surfaceSubtle)
			.border(1.dp, boxTint.copy(alpha = if (drop.showsTick) 1f else 0.35f), RoundedCornerShape(10.dp))
			.clickable {
				val choice = drop.choice
				if (choice != null) onToggle(choice) else onExplain(drop)
			}
			.heightIn(min = 44.dp)
			.padding(horizontal = 12.dp, vertical = 10.dp)
			.semantics { selected = drop.showsTick },
		verticalAlignment = Alignment.CenterVertically,
		horizontalArrangement = Arrangement.spacedBy(10.dp),
	) {
		Icon(
			imageVector = if (drop.showsTick) Glyph.CHECK_BOX else Glyph.CHECK_BOX_BLANK,
			contentDescription = null,
			tint = boxTint,
			modifier = Modifier.size(18.dp),
		)
		Text(
			text = SharedArticlesDropPresentation.title(drop, translations),
			style = MaterialTheme.typography.bodySmall,
			color = titleTint,
			modifier = Modifier.weight(1f),
		)
		if (drop.choice == null) {
			Icon(
				imageVector = Glyph.LOCK,
				contentDescription = null,
				tint = titleTint,
				modifier = Modifier.size(14.dp),
			)
		}
	}
}

@Composable
internal fun OfflineDownloadRow(status: OfflineDownloadStatus, translations: Translations, onDismiss: () -> Unit, onContinue: () -> Unit) {
	val brand = LocalBrandColors.current
	Row(
		modifier = Modifier
			.padding(horizontal = 16.dp, vertical = 4.dp)
			.fillMaxWidth(),
		verticalAlignment = Alignment.CenterVertically,
		horizontalArrangement = Arrangement.spacedBy(10.dp),
	) {
		Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
			LinearProgressIndicator(
				progress = { status.fraction },
				modifier = Modifier
					.fillMaxWidth()
					.height(6.dp),
				color = brand.success,
				trackColor = brand.border,
				strokeCap = StrokeCap.Round,
				gapSize = 0.dp,
				drawStopIndicator = {},
			)
			Text(text = status.label(translations), style = MaterialTheme.typography.bodySmall, color = brand.textSecondary)
		}
		if (status.offersContinue) {
			TextButton(onClick = onContinue, modifier = Modifier.heightIn(min = 48.dp), colors = brandTextButtonColors()) {
				Text(stringResource(R.string.offline_download_continue))
			}
		}
		IconButton(onClick = onDismiss) {
			Icon(imageVector = Glyph.CLOSE_CIRCLE, contentDescription = status.dismissLabel(translations), tint = brand.textSecondary)
		}
	}
}

/**
 * The readlist switcher: an icon that opens a menu of the reader's readlists in
 * server order, each badged for its role (a share destination or a plain list) and
 * checked when it is the one on screen. Selecting one switches to it.
 */
@Composable
private fun ReadlistSwitcher(
	menu: List<ReadlistMenuItem>,
	setHomeTitle: String?,
	onSetHome: () -> Unit,
	onSelect: (ReadlistMenuItem) -> Unit,
) {
	var open by remember { mutableStateOf(false) }
	IconButton(onClick = { open = true }) {
		Icon(imageVector = Glyph.LIST, contentDescription = stringResource(R.string.readlist_readlists_title))
	}
	DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
		for (item in menu) {
			DropdownMenuItem(
				text = { Text(text = if (item.isHome) "${item.label} · Home" else item.label) },
				onClick = {
					open = false
					onSelect(item)
				},
				leadingIcon = {
					Icon(
						imageVector = if (item.isShareTarget) Glyph.SHARE else Glyph.LIST,
						contentDescription = null,
					)
				},
				trailingIcon = if (item.isSelected) {
					{ Icon(imageVector = Glyph.CHECK, contentDescription = null) }
				} else {
					null
				},
			)
		}
		if (setHomeTitle != null) {
			HorizontalDivider()
			DropdownMenuItem(
				text = { Text(setHomeTitle) },
				onClick = {
					open = false
					onSetHome()
				},
			)
		}
	}
}

/**
 * Edge-to-edge like the reader/account sheet: the help page is chromeless and
 * renders its own back link, so it owns the full sheet.
 */
@Composable
private fun AddLinkInstructionsSheet(onDismiss: () -> Unit, onUploadFile: (() -> Unit)?) {
	val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
	val scope = rememberCoroutineScope()
	ModalBottomSheet(
		onDismissRequest = onDismiss,
		sheetState = sheetState,
		containerColor = MaterialTheme.colorScheme.surface,
	) {
		Box(modifier = Modifier.fillMaxSize()) {
			AddLinkInstructions(
				baseUrl = AppConfig.serverBaseUrl,
				onDismiss = {
					scope.launch { sheetState.hide() }.invokeOnCompletion { onDismiss() }
				},
				onUploadFile = onUploadFile?.let { pick ->
					{
						onDismiss()
						pick()
					}
				},
			)
		}
	}
}

@Composable
private fun ToolbarControl(affordance: Affordance, onTap: () -> Unit) {
	val presentation = affordance.presentation
	val colors = LocalBrandColors.current
	if (presentation.showsTitle) {
		val ink = presentation.tint.ink(colors)
		TextButton(
			onClick = onTap,
			colors = if (ink == null) {
				brandTextButtonColors()
			} else {
				ButtonDefaults.textButtonColors(contentColor = ink)
			},
		) {
			Icon(
				imageVector = presentation.icon.glyph,
				contentDescription = null,
				modifier = Modifier.size(ButtonDefaults.IconSize),
			)
			Spacer(modifier = Modifier.width(ButtonDefaults.IconSpacing))
			Text(text = affordance.label)
		}
	} else {
		IconButton(onClick = onTap) {
			Icon(
				imageVector = presentation.icon.glyph,
				contentDescription = affordance.label,
				tint = presentation.tint.fill(colors) ?: LocalContentColor.current,
			)
		}
	}
}

@Composable
private fun TabStrip(
	tabs: List<ReadlistTab>,
	selectedHref: String?,
	onSelect: (String) -> Unit,
) {
	val statusLabel = stringResource(R.string.readlist_reading_status)
	SingleChoiceSegmentedButtonRow(
		modifier = Modifier
			.fillMaxWidth()
			.padding(horizontal = 16.dp, vertical = 8.dp)
			.semantics { contentDescription = statusLabel },
	) {
		tabs.forEachIndexed { index, tab ->
			SegmentedButton(
				selected = tab.href == selectedHref,
				onClick = { onSelect(tab.href) },
				shape = SegmentedButtonDefaults.itemShape(index = index, count = tabs.size),
			) {
				Text(text = tab.label)
			}
		}
	}
}

@Composable
internal fun ArticleList(
	state: ReadingListState,
	clock: Clock,
	onOpen: (Article) -> Unit,
	onOpenOriginal: (String) -> Unit,
	onRecover: (SirenLink) -> Unit,
	onActivate: (Affordance) -> Unit,
	onSort: (SortChoice) -> Unit,
	onLoadMore: suspend () -> Unit,
	translations: Translations,
	listState: LazyListState,
) {
	val header = ResultsHeaderPresentation.of(state = state, translations = translations)
	LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
		header?.let { shown ->
			item(key = "results-header") { ReadlistResultsHeader(presentation = shown, onChoose = onSort) }
		}

		itemsIndexed(state.articles, key = { _, article -> article.id }) { index, article ->
			ArticleItem(
				article = article,
				edge = PanelEdge(isFirst = index == 0 && header == null, isLast = index == state.articles.lastIndex),
				clock = clock,
				processingReceivedAt = state.processingReceivedAt[article.id],
				isAvailableOffline = state.isAvailableOffline(article, now = clock.instant()),
				isListStored = state.isOffline,
				translations = translations,
				onOpen = if (article.readHref == null) null else ({ onOpen(article) }),
				onOpenOriginal = onOpenOriginal,
				onRecover = { article.uploadAgainLink?.let(onRecover) },
				onActivate = onActivate,
			)
		}

		if (state.hasMore) {
			item(key = "load-more") {
				ReadlistFooter(identity = state.footerIdentity, onLoadMore = onLoadMore)
			}
		}
	}
}

/**
 * One row with its per-item controls, rendered from the advertised affordances.
 * The label is the server's `title`; the icon, tint and destructive role are
 * derived client-side from the affordance's wire token. A destructive control
 * routes through a confirmation before invoking, which guards the irreversible
 * `delete`. Every rendered control resolves to an effect in `activate` — an
 * action invokes, a link opens — so none silently no-ops.
 */
@Composable
private fun ArticleItem(
	article: Article,
	edge: PanelEdge,
	clock: Clock,
	processingReceivedAt: Instant?,
	isAvailableOffline: Boolean,
	isListStored: Boolean,
	onOpen: (() -> Unit)?,
	onOpenOriginal: (String) -> Unit,
	onRecover: () -> Unit,
	onActivate: (Affordance) -> Unit,
	translations: Translations,
) {
	val scope = rememberCoroutineScope()
	val swipe = rememberSwipeToDismissBoxState()
	var menuOpen by remember { mutableStateOf(false) }
	val controls = article.rowControls
	val fullSwipeControl = article.fullSwipeControl
	val brand = LocalBrandColors.current
	val fill = if (article.isRead) brand.card else brand.secondary
	val collapse: () -> Unit = { scope.launch { swipe.reset() } }

	if (controls.isEmpty()) {
		Box(
			modifier = Modifier
				.fillMaxWidth()
				.padding(edge.rowInsets),
		) {
			Box(
				modifier = Modifier
					.background(brand.border, edge.borderShape)
					.padding(edge.borderInsets)
					.background(fill, edge.fillShape),
			) {
				ArticleRow(
					article = article,
					clock = clock,
					processingReceivedAt = processingReceivedAt,
					isAvailableOffline = isAvailableOffline,
					isListStored = isListStored,
					translations = translations,
					onOpen = onOpen,
					onOpenOriginal = onOpenOriginal,
					onRecover = onRecover,
				)
			}
		}
		return
	}

	Box(
		modifier = Modifier
			.fillMaxWidth()
			.padding(edge.rowInsets),
	) {
		SwipeToDismissBox(
			state = swipe,
			modifier = Modifier.clip(edge.borderShape),
			enableDismissFromStartToEnd = false,
			onDismiss = {
				if (fullSwipeControl != null) {
					collapse()
					onActivate(fullSwipeControl)
				}
			},
			backgroundContent = {
				RowControlsTray(
					controls = controls,
					onCollapse = collapse,
					onActivate = { affordance ->
						collapse()
						onActivate(affordance)
					},
				)
			},
		) {
			Box(
				modifier = Modifier
					.background(brand.border, edge.borderShape)
					.padding(edge.borderInsets)
					.background(fill, edge.fillShape),
			) {
				ArticleRow(
					article = article,
					clock = clock,
					processingReceivedAt = processingReceivedAt,
					isAvailableOffline = isAvailableOffline,
					isListStored = isListStored,
					translations = translations,
					onOpen = onOpen,
					onOpenOriginal = onOpenOriginal,
					onRecover = onRecover,
					modifier = Modifier
						.semantics {
							customActions = controls.map { affordance ->
								CustomAccessibilityAction(affordance.label) {
									onActivate(affordance)
									true
								}
							}
						}
						.longPressAheadOfTap { menuOpen = true },
				)
				DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
					for (affordance in controls) {
						val presentation = affordance.presentation
						val tint = presentation.tint.ink(LocalBrandColors.current)
						DropdownMenuItem(
							text = { Text(text = affordance.label) },
							onClick = {
								menuOpen = false
								onActivate(affordance)
							},
							leadingIcon = { Icon(imageVector = presentation.icon.glyph, contentDescription = null) },
							colors = if (tint == null) {
								MenuDefaults.itemColors()
							} else {
								MenuDefaults.itemColors(textColor = tint, leadingIconColor = tint)
							},
						)
					}
				}
			}
		}
	}
}

internal data class PanelEdge(val isFirst: Boolean, val isLast: Boolean) {
	val rowInsets: PaddingValues
		get() = PaddingValues(
			start = GUTTER,
			end = GUTTER,
			top = if (isFirst) GUTTER else 0.dp,
			bottom = if (isLast) GUTTER else 0.dp,
		)

	val borderInsets: PaddingValues
		get() = PaddingValues(
			start = BORDER_WIDTH,
			end = BORDER_WIDTH,
			top = BORDER_WIDTH,
			bottom = if (isLast) BORDER_WIDTH else 0.dp,
		)

	val borderShape: RoundedCornerShape get() = cornerShape(CORNER_RADIUS)

	val fillShape: RoundedCornerShape get() = cornerShape(CORNER_RADIUS - BORDER_WIDTH)

	private fun cornerShape(radius: Dp): RoundedCornerShape =
		RoundedCornerShape(
			topStart = if (isFirst) radius else 0.dp,
			topEnd = if (isFirst) radius else 0.dp,
			bottomStart = if (isLast) radius else 0.dp,
			bottomEnd = if (isLast) radius else 0.dp,
		)

	private companion object {
		val CORNER_RADIUS = 12.dp
		val BORDER_WIDTH = 1.dp
	}
}

internal val GUTTER = 16.dp

@Composable
private fun RowControlsTray(
	controls: List<Affordance>,
	onCollapse: () -> Unit,
	onActivate: (Affordance) -> Unit,
) {
	Row(
		modifier = Modifier
			.fillMaxSize()
			.background(MaterialTheme.colorScheme.surfaceContainerHighest)
			.clickable(
				interactionSource = remember { MutableInteractionSource() },
				indication = null,
				onClick = onCollapse,
			),
		horizontalArrangement = Arrangement.End,
	) {
		for (affordance in controls) {
			val presentation = affordance.presentation
			Column(
				modifier = Modifier
					.fillMaxHeight()
					.background(presentation.tint.trayFill() ?: MaterialTheme.colorScheme.primary)
					.clickable(onClick = { onActivate(affordance) })
					.padding(horizontal = 16.dp),
				verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
				horizontalAlignment = Alignment.CenterHorizontally,
			) {
				Icon(imageVector = presentation.icon.glyph, contentDescription = null, tint = Color.White)
				Text(text = affordance.label, style = MaterialTheme.typography.labelSmall, color = Color.White)
			}
		}
	}
}

private fun Modifier.longPressAheadOfTap(onLongPress: () -> Unit): Modifier =
	pointerInput(Unit) {
		awaitEachGesture {
			val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
			val slop = viewConfiguration.touchSlop
			val released = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
				var held = true
				while (held) {
					val event = awaitPointerEvent(PointerEventPass.Initial)
					val change = event.changes.firstOrNull { it.id == down.id }
					held = change != null &&
						change.pressed &&
						(change.position - down.position).getDistance() <= slop
				}
			}
			if (released != null) return@awaitEachGesture
			onLongPress()
			var pressed = true
			while (pressed) {
				val event = awaitPointerEvent(PointerEventPass.Initial)
				for (change in event.changes) change.consume()
				pressed = event.changes.any { it.pressed }
			}
		}
	}

@Composable
private fun EmptyState(isOffline: Boolean, translations: Translations) {
	Column(
		verticalArrangement = Arrangement.spacedBy(12.dp),
		horizontalAlignment = Alignment.CenterHorizontally,
	) {
		Icon(
			imageVector = if (isOffline) Glyph.WIFI_OFF else Glyph.TRAY,
			contentDescription = null,
			modifier = Modifier.size(44.dp),
			tint = MaterialTheme.colorScheme.onSurfaceVariant,
		)
		if (isOffline) {
			Text(
				text = translations.text(TranslationKey.OFFLINE_EMPTY_LIST),
				style = MaterialTheme.typography.titleMedium,
				textAlign = TextAlign.Center,
			)
		} else {
			Text(text = stringResource(R.string.readlist_empty_title), style = MaterialTheme.typography.titleMedium)
			Text(
				text = stringResource(R.string.readlist_empty_body),
				style = MaterialTheme.typography.bodyMedium,
				color = MaterialTheme.colorScheme.onSurfaceVariant,
				textAlign = TextAlign.Center,
			)
		}
	}
}

@Composable
internal fun Banner(
	text: String,
	tone: BannerTone,
	onDismiss: () -> Unit,
	modifier: Modifier = Modifier,
	action: (@Composable (ink: Color) -> Unit)? = null,
) {
	val colors = LocalBrandColors.current
	val fill = tone.fill(colors)
	val ink = tone.ink(colors)
	val backdrop = tone.backdrop(colors)
	Row(
		modifier = modifier
			.background(backdrop)
			.padding(16.dp)
			.fillMaxWidth()
			.background(fill, RoundedCornerShape(10.dp))
			.padding(12.dp),
		verticalAlignment = Alignment.CenterVertically,
	) {
		Text(
			text = text,
			style = MaterialTheme.typography.bodySmall,
			color = ink,
			modifier = Modifier.weight(1f),
		)
		action?.invoke(ink)
		IconButton(onClick = onDismiss) {
			Icon(imageVector = Glyph.CLOSE_CIRCLE, contentDescription = stringResource(R.string.readlist_dismiss), tint = ink)
		}
	}
}

private val AffordanceIcon.glyph: ImageVector
	get() = when (this) {
		AffordanceIcon.PLUS -> Glyph.PLUS
		AffordanceIcon.KEY -> Glyph.KEY
		AffordanceIcon.CHECKMARK_CIRCLE -> Glyph.CHECKMARK_CIRCLE
		AffordanceIcon.TRASH -> Glyph.TRASH
		AffordanceIcon.MAGNIFYING_GLASS -> Glyph.MAGNIFYING_GLASS
		AffordanceIcon.PERSON_CIRCLE -> Glyph.PERSON_CIRCLE
		AffordanceIcon.ELLIPSIS_CIRCLE -> Glyph.ELLIPSIS_CIRCLE
	}

internal object Glyph {
	val PLUS: ImageVector = materialGlyph(
		name = "Plus",
		pathData = "M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z",
	)
	val KEY: ImageVector = materialGlyph(
		name = "Key",
		pathData = "M12.65 10C11.83 7.67 9.61 6 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6c2.61 0 4.83-1.67 " +
			"5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z",
	)
	val CHECKMARK_CIRCLE: ImageVector = materialGlyph(
		name = "CheckmarkCircle",
		pathData = "M16.59 7.58L10 14.17l-3.59-3.58L5 12l5 5 8-8zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 " +
			"10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z",
	)
	val TRASH: ImageVector = materialGlyph(
		name = "Trash",
		pathData = "M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z",
	)
	val MAGNIFYING_GLASS: ImageVector = materialGlyph(
		name = "MagnifyingGlass",
		pathData = "M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 " +
			"9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 " +
			"0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z",
	)
	val PERSON_CIRCLE: ImageVector = materialGlyph(
		name = "PersonCircle",
		pathData = "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 " +
			"1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2c-2.5 0-4.71-1.28-6-3.22.03-1.99 " +
			"4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08-1.29 1.94-3.5 3.22-6 3.22z",
	)
	val ELLIPSIS_CIRCLE: ImageVector = materialGlyph(
		name = "EllipsisCircle",
		pathData = "M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 " +
			"2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z",
	)
	val TRAY: ImageVector = materialGlyph(
		name = "Tray",
		pathData = "M19 3H4.99c-1.11 0-1.98.89-1.98 2L3 19c0 1.1.88 2 1.99 2H19c1.1 0 2-.9 2-2V5c0-" +
			"1.11-.9-2-2-2zm0 12h-4c0 1.66-1.35 3-3 3s-3-1.34-3-3H4.99V5H19v10z",
	)
	val WIFI_OFF: ImageVector = materialGlyph(
		name = "WifiOff",
		pathData = "M22.99 9C19.15 5.16 13.8 3.76 8.84 4.78l2.52 2.52c3.47-.17 6.99 1.05 9.63 3.7l2-2zm-4 " +
			"4c-1.29-1.29-2.84-2.13-4.49-2.56l3.53 3.53.96-.97zM2 3.05L5.07 6.1C3.6 6.82 2.22 7.78 1 9l1.99 " +
			"2c1.24-1.24 2.67-2.16 4.2-2.77l2.24 2.24C7.81 10.89 6.27 11.73 5 13v.01L6.99 15c1.36-1.36 3.14-2.04 " +
			"4.92-2.06L18.98 20l1.27-1.26L3.29 1.79 2 3.05zM9 17l3 3 3-3c-1.65-1.66-4.34-1.66-6 0z",
	)
	val CLOSE_CIRCLE: ImageVector = materialGlyph(
		name = "CloseCircle",
		pathData = "M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 " +
			"17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z",
	)
	val DOWNLOAD_CIRCLE: ImageVector = materialGlyph(
		name = "DownloadCircle",
		pathData = "M12 2C6.49 2 2 6.49 2 12s4.49 10 10 10 10-4.49 10-10S17.51 2 12 2zm-1 8V6h2v4h3l-4 4-4-4h3zm6 7H7v-2h10v2z",
	)
	val LIST: ImageVector = materialGlyph(
		name = "List",
		pathData = "M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z",
	)
	val SHARE: ImageVector = materialGlyph(
		name = "Share",
		pathData = "M9 16h6v-6h4l-7-7-7 7h4v6zm-4 2h14v2H5v-2z",
	)
	val ARROW_UP: ImageVector = materialGlyph(
		name = "ArrowUp",
		pathData = "M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z",
	)
	val ARROW_DOWN: ImageVector = materialGlyph(
		name = "ArrowDown",
		pathData = "M20 12l-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8 8-8z",
	)
	val CHECK: ImageVector = materialGlyph(
		name = "Check",
		pathData = "M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z",
	)
	val CHECK_BOX: ImageVector = materialGlyph(
		name = "CheckBox",
		pathData = "M19 3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.11 0 2-.9 2-2V5c0-1.1-.89-2-2-2zm-9 " +
			"14l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z",
	)
	val CHECK_BOX_BLANK: ImageVector = materialGlyph(
		name = "CheckBoxBlank",
		pathData = "M19 5v14H5V5h14m0-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z",
	)
	val LOCK: ImageVector = materialGlyph(
		name = "Lock",
		pathData = "M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 " +
			"0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 " +
			"1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z",
	)
	val SKIP_BACK: ImageVector = materialGlyph(
		name = "SkipBack",
		pathData = "M6 6h2v12H6zm3.5 6l8.5 6V6z",
	)
	val PLAY: ImageVector = materialGlyph(
		name = "Play",
		pathData = "M8 5v14l11-7z",
	)
	val PAUSE: ImageVector = materialGlyph(
		name = "Pause",
		pathData = "M6 19h4V5H6v14zm8-14v14h4V5h-4z",
	)
	val SKIP_FORWARD: ImageVector = materialGlyph(
		name = "SkipForward",
		pathData = "M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z",
	)
}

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

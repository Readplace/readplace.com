package com.readplace.android.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.SubcomposeAsyncImage
import coil3.compose.SubcomposeAsyncImageContent
import com.readplace.android.R
import com.readplace.android.core.Translations
import com.readplace.android.core.Article
import com.readplace.android.core.SirenLink
import kotlinx.coroutines.delay
import java.time.Clock
import java.time.Instant

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ArticleRow(
	article: Article,
	clock: Clock,
	processingReceivedAt: Instant?,
	isAvailableOffline: Boolean,
	isListStored: Boolean,
	onOpen: (() -> Unit)?,
	onOpenOriginal: (String) -> Unit,
	onRecover: () -> Unit,
	onOpenEmail: (SirenLink) -> Unit,
	translations: Translations,
	modifier: Modifier = Modifier,
) {
	val presentation = ArticlePresentation.of(article, clock, isAvailableOffline = isAvailableOffline, isListStored = isListStored, translations = translations)
	val brand = LocalBrandColors.current
	val limits = RowTextLimits.of(LocalDensity.current.fontScale)
	val opens = if (onOpen == null) {
		Modifier.semantics(mergeDescendants = true) {}
	} else {
		Modifier.clickable(role = Role.Button, onClick = onOpen)
	}

	Column(
		modifier = modifier
			.fillMaxWidth()
			.then(opens)
			.padding(12.dp),
		verticalArrangement = Arrangement.spacedBy(8.dp),
	) {
		FlowRow(
			horizontalArrangement = Arrangement.spacedBy(8.dp),
			verticalArrangement = Arrangement.spacedBy(4.dp),
			itemVerticalAlignment = Alignment.CenterVertically,
		) {
			ReadMarker(isRead = presentation.isRead, statusLabel = presentation.statusLabel)

			presentation.metaText?.let { metaText ->
				Text(
					text = metaText,
					style = MaterialTheme.typography.bodySmall,
					color = brand.textSecondary,
					maxLines = limits.metaMaxLines,
					overflow = TextOverflow.Ellipsis,
				)
			}

			val processingLabel = presentation.processingLabel
			if (processingLabel != null) {
				ProcessingStatus(label = processingLabel, presentation = presentation, receivedAt = processingReceivedAt, maxLines = limits.metaMaxLines)
			}

			presentation.offlineBadgeLabel?.let { OfflineBadge(label = it) }
		}

		Row(verticalAlignment = Alignment.Top) {
			Column(
				modifier = Modifier.weight(1f),
				verticalArrangement = Arrangement.spacedBy(4.dp),
			) {
				Text(
					text = presentation.title,
					style = MaterialTheme.typography.titleMedium,
					color = if (presentation.isRead) brand.textSecondary else brand.textPrimary,
					maxLines = limits.titleMaxLines,
				)

				presentation.notice?.let { notice ->
					Text(
						text = notice,
						style = MaterialTheme.typography.bodySmall,
						color = brand.textSecondary,
						maxLines = limits.noticeMaxLines,
					)
				}

				presentation.recoveryLabel?.let { label ->
					TextButton(onClick = onRecover) {
						Text(text = label, style = MaterialTheme.typography.labelLarge, color = brand.primaryText)
					}
				}

				presentation.excerpt?.let { excerpt ->
					Text(
						text = excerpt,
						style = MaterialTheme.typography.bodyMedium,
						color = brand.textSecondary,
						maxLines = limits.excerptMaxLines,
						overflow = TextOverflow.Ellipsis,
					)
				}
			}

			presentation.thumbnailUrl?.takeIf { limits.showsThumbnail }?.let { url -> Thumbnail(url = url) }
		}

		presentation.suggestion?.let { suggestion ->
			Text(
				text = suggestion,
				style = MaterialTheme.typography.bodySmall,
				color = brand.textSecondary,
			)
		}

		if (presentation.source != null || presentation.via != null) {
			SourceLine(articleId = article.id, source = presentation.source, via = presentation.via, maxLines = limits.metaMaxLines, onOpenOriginal = onOpenOriginal, onOpenEmail = onOpenEmail)
		}
	}
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SourceLine(
	articleId: String,
	source: ArticlePresentation.Source?,
	via: ArticlePresentation.Via?,
	maxLines: Int,
	onOpenOriginal: (String) -> Unit,
	onOpenEmail: (SirenLink) -> Unit,
) {
	val brand = LocalBrandColors.current
	var senderShown by rememberSaveable(articleId) { mutableStateOf(false) }
	Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
		FlowRow(
			horizontalArrangement = Arrangement.spacedBy(12.dp),
			verticalArrangement = Arrangement.Center,
			itemVerticalAlignment = Alignment.CenterVertically,
		) {
			source?.let { SourceLabel(source = it, maxLines = maxLines, onOpenOriginal = onOpenOriginal) }
			via?.let { shown ->
				ViaLabel(via = shown, senderShown = senderShown, onToggleSender = { senderShown = !senderShown }, onOpenEmail = onOpenEmail)
			}
		}
		val sender = via?.sender
		if (senderShown && sender != null) {
			Column(modifier = Modifier.padding(start = 4.dp)) {
				Text(text = sender.name, style = MaterialTheme.typography.bodyMedium, color = brand.textPrimary)
				Text(text = sender.address, style = MaterialTheme.typography.bodyMedium, color = brand.textSecondary)
			}
		}
	}
}

@Composable
private fun ViaLabel(via: ArticlePresentation.Via, senderShown: Boolean, onToggleSender: () -> Unit, onOpenEmail: (SirenLink) -> Unit) {
	val brand = LocalBrandColors.current
	val disclosure = via.disclosureLabel
	val disclosureState = stringResource(if (senderShown) R.string.article_row_expanded else R.string.article_row_collapsed)
	val emailLink = via.emailLink
	val viaModifier = when {
		emailLink != null ->
			Modifier
				.minimumInteractiveComponentSize()
				.clickable(onClickLabel = via.openEmailLabel, role = Role.Button) { onOpenEmail(emailLink) }
		disclosure != null ->
			Modifier
				.minimumInteractiveComponentSize()
				.clickable(onClickLabel = disclosure, role = Role.Button, onClick = onToggleSender)
				.semantics { stateDescription = disclosureState }
		else -> Modifier
	}
	Row(verticalAlignment = Alignment.CenterVertically) {
		Text(
			text = via.label,
			style = MaterialTheme.typography.bodySmall,
			color = if (emailLink == null && disclosure == null) brand.textSecondary else brand.primaryText,
			modifier = Modifier.weight(1f, fill = false).then(viaModifier),
		)
		if (emailLink != null && disclosure != null) {
			IconButton(onClick = onToggleSender, modifier = Modifier.semantics { stateDescription = disclosureState }) {
				Icon(
					imageVector = if (senderShown) CollapseGlyph else ExpandGlyph,
					contentDescription = disclosure,
					tint = brand.primaryText,
					modifier = Modifier.size(20.dp),
				)
			}
		}
	}
}

@Composable
private fun SourceLabel(source: ArticlePresentation.Source, maxLines: Int, onOpenOriginal: (String) -> Unit) {
	val brand = LocalBrandColors.current
	val url = source.originalUrl
	val modifier = if (url == null) {
		Modifier
	} else {
		Modifier
			.minimumInteractiveComponentSize()
			.clickable(onClickLabel = source.actionLabel, role = Role.Button) { onOpenOriginal(url) }
	}
	Text(
		text = source.label,
		style = MaterialTheme.typography.bodySmall,
		color = if (url == null) brand.textSecondary else brand.primaryText,
		maxLines = maxLines,
		overflow = TextOverflow.Ellipsis,
		modifier = modifier,
	)
}

@Composable
private fun ProcessingStatus(label: String, presentation: ArticlePresentation, receivedAt: Instant?, maxLines: Int) {
	val brand = LocalBrandColors.current
	val now by produceState(Instant.now(), receivedAt) {
		while (true) {
			delay(1_000)
			value = Instant.now()
		}
	}
	Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
		CircularProgressIndicator(
			modifier = Modifier.size(12.dp),
			color = brand.primaryText,
			strokeWidth = 1.5.dp,
		)
		Text(
			text = label,
			style = MaterialTheme.typography.bodySmall,
			color = brand.textSecondary,
			maxLines = maxLines,
			overflow = TextOverflow.Ellipsis,
		)
	}
	presentation.estimateText(receivedAt, now)?.let { estimate ->
		Text(
			text = estimate,
			style = MaterialTheme.typography.bodySmall,
			color = brand.textSecondary,
			maxLines = maxLines,
		)
	}
}

@Composable
private fun ReadMarker(isRead: Boolean, statusLabel: String) {
	val brand = LocalBrandColors.current
	if (isRead) {
		Icon(
			imageVector = CheckmarkGlyph,
			contentDescription = statusLabel,
			tint = brand.successText,
			modifier = Modifier.size(12.dp),
		)
	} else {
		Box(
			modifier = Modifier
				.size(8.dp)
				.clip(CircleShape)
				.background(brand.primaryText)
				.semantics { contentDescription = statusLabel },
		)
	}
}

@Composable
private fun OfflineBadge(label: String) {
	val brand = LocalBrandColors.current
	val ink = offlineBadgeInk(LocalIsDarkTheme.current)
	val shape = RoundedCornerShape(percent = 50)
	Row(
		horizontalArrangement = Arrangement.spacedBy(4.dp),
		verticalAlignment = Alignment.CenterVertically,
		modifier = Modifier
			.background(brand.success.copy(alpha = 0.12f), shape)
			.border(1.dp, brand.success, shape)
			.padding(horizontal = 8.dp, vertical = 2.dp)
			.clearAndSetSemantics { contentDescription = label },
	) {
		Text(
			text = label,
			style = MaterialTheme.typography.labelSmall,
			fontWeight = FontWeight.SemiBold,
			color = ink,
		)
		Icon(
			imageVector = CheckmarkGlyph,
			contentDescription = null,
			tint = ink,
			modifier = Modifier.size(10.dp),
		)
	}
}

@Composable
private fun Thumbnail(url: String) {
	val frame = Modifier
		.padding(start = 12.dp)
		.width(72.dp)
		.height(54.dp)
	SubcomposeAsyncImage(
		model = url,
		contentDescription = null,
		contentScale = ContentScale.Crop,
		loading = { Box(modifier = frame) },
		success = { SubcomposeAsyncImageContent(modifier = frame.clip(RoundedCornerShape(8.dp))) },
		error = {},
	)
}

private val CheckmarkGlyph: ImageVector by lazy {
	materialGlyph(
		name = "Checkmark",
		pathData = "M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z",
	)
}

private val ExpandGlyph: ImageVector by lazy {
	materialGlyph(
		name = "Expand",
		pathData = "M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z",
	)
}

private val CollapseGlyph: ImageVector by lazy {
	materialGlyph(
		name = "Collapse",
		pathData = "M7.41 15.41L12 10.83l4.59 4.58L18 14l-6-6-6 6z",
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

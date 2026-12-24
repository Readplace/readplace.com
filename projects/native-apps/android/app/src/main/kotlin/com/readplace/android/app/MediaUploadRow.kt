package com.readplace.android.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.readplace.android.R
import com.readplace.android.core.SirenLink
import com.readplace.android.core.media.MediaUploadId

@Composable
internal fun MediaUploadRows(
	lines: List<MediaUploadLine>,
	onDismiss: (MediaUploadId) -> Unit,
	onTryAgain: (MediaUploadId) -> Unit,
	onOpen: (MediaUploadId, SirenLink) -> Unit,
) {
	for (line in lines) {
		UploadLine(line, onDismiss = { onDismiss(line.id) }, onTryAgain = { onTryAgain(line.id) }, onOpen = { onOpen(line.id, it) })
	}
}

@Composable
private fun UploadLine(line: MediaUploadLine, onDismiss: () -> Unit, onTryAgain: () -> Unit, onOpen: (SirenLink) -> Unit) =
	when (line) {
		is MediaUploadLine.Running -> RunningUploadRow(line)
		is MediaUploadLine.Saved -> SavedUploadRow(line, onDismiss, onOpen)
		is MediaUploadLine.Failed -> FailedUploadBanner(line, onDismiss, onTryAgain)
	}

@Composable
private fun FailedUploadBanner(line: MediaUploadLine.Failed, onDismiss: () -> Unit, onTryAgain: () -> Unit) {
	Banner(
		text = line.text,
		tone = BannerTone.ERROR,
		onDismiss = onDismiss,
		modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
		action = { ink ->
			if (line.canRetry) {
				TextButton(
					onClick = onTryAgain,
					modifier = Modifier.heightIn(min = 48.dp),
					colors = ButtonDefaults.textButtonColors(contentColor = ink),
				) {
					Text(stringResource(R.string.media_upload_try_again))
				}
			}
		},
	)
}

@Composable
private fun RunningUploadRow(line: MediaUploadLine.Running) {
	val brand = LocalBrandColors.current
	Column(
		modifier = Modifier
			.padding(horizontal = 16.dp, vertical = 4.dp)
			.fillMaxWidth()
			.semantics(mergeDescendants = true) {},
		verticalArrangement = Arrangement.spacedBy(6.dp),
	) {
		FileName(line.fileName)
		LinearProgressIndicator(
			progress = { line.fraction },
			modifier = Modifier
				.fillMaxWidth()
				.height(6.dp),
			color = brand.success,
			trackColor = brand.border,
			strokeCap = StrokeCap.Round,
			gapSize = 0.dp,
			drawStopIndicator = {},
		)
		Text(text = line.text, style = MaterialTheme.typography.bodySmall, color = brand.textSecondary)
		line.more?.let { Text(text = it, style = MaterialTheme.typography.bodySmall, color = brand.textSecondary) }
	}
}

@Composable
private fun SavedUploadRow(line: MediaUploadLine.Saved, onDismiss: () -> Unit, onOpen: (SirenLink) -> Unit) {
	val brand = LocalBrandColors.current
	Row(
		modifier = Modifier
			.padding(horizontal = 16.dp, vertical = 4.dp)
			.fillMaxWidth()
			.semantics { liveRegion = LiveRegionMode.Polite },
		verticalAlignment = Alignment.CenterVertically,
		horizontalArrangement = Arrangement.spacedBy(10.dp),
	) {
		Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
			FileName(line.fileName)
			Text(text = line.text, style = MaterialTheme.typography.bodySmall, color = brand.success)
		}
		line.open?.let { link ->
			TextButton(
				onClick = { onOpen(link) },
				modifier = Modifier.heightIn(min = 48.dp),
				colors = ButtonDefaults.textButtonColors(contentColor = brand.textPrimary),
			) {
				Text(text = link.title.orEmpty())
			}
		}
		IconButton(onClick = onDismiss) {
			Icon(imageVector = Glyph.CLOSE_CIRCLE, contentDescription = stringResource(R.string.readlist_dismiss), tint = brand.textSecondary)
		}
	}
}

@Composable
private fun FileName(name: String) {
	Text(
		text = name,
		style = MaterialTheme.typography.bodyMedium,
		color = LocalBrandColors.current.textPrimary,
		maxLines = 1,
		overflow = TextOverflow.MiddleEllipsis,
	)
}

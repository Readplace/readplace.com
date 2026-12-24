package com.readplace.android.share

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.readplace.android.R
import com.readplace.android.app.MediaUploadRows
import com.readplace.android.core.SirenLink
import com.readplace.android.core.media.MediaUploadId

@Composable
internal fun MediaSendCard(uploading: SharedFileView.Uploading) {
	Column(
		modifier = Modifier.fillMaxWidth(),
		horizontalAlignment = Alignment.CenterHorizontally,
		verticalArrangement = Arrangement.spacedBy(8.dp),
	) {
		Text(
			text = stringResource(R.string.share_file_uploading_in_background),
			style = MaterialTheme.typography.titleMedium,
			textAlign = TextAlign.Center,
		)
		Text(
			text = uploading.fileName,
			style = MaterialTheme.typography.bodyMedium,
			maxLines = 1,
			overflow = TextOverflow.MiddleEllipsis,
		)
		LinearProgressIndicator(
			progress = { (uploading.percent ?: 0) / FULL },
			modifier = Modifier.fillMaxWidth(),
		)
		uploading.percent?.let { percent ->
			Text(
				text = stringResource(R.string.media_upload_status_percent, percent.toString()),
				style = MaterialTheme.typography.bodySmall,
				color = MaterialTheme.colorScheme.onSurfaceVariant,
			)
		}
		Text(
			text = stringResource(R.string.share_file_uploading_in_background_detail),
			style = MaterialTheme.typography.bodySmall,
			color = MaterialTheme.colorScheme.onSurfaceVariant,
			textAlign = TextAlign.Center,
		)
	}
}

@Composable
internal fun SeveralFilesCard(
	several: SharedFileView.Several,
	onDismiss: (MediaUploadId) -> Unit,
	onTryAgain: (MediaUploadId) -> Unit,
	onOpen: (SirenLink) -> Unit,
	onDone: () -> Unit,
) {
	Column(
		modifier = Modifier.fillMaxWidth(),
		horizontalAlignment = Alignment.CenterHorizontally,
		verticalArrangement = Arrangement.spacedBy(8.dp),
	) {
		several.count?.let { count ->
			Text(
				text = if (count == 1) stringResource(R.string.share_file_uploading_in_background) else stringResource(R.string.share_files_uploading, count.toString()),
				style = MaterialTheme.typography.titleMedium,
				textAlign = TextAlign.Center,
			)
		}
		MediaUploadRows(lines = several.lines, onDismiss = onDismiss, onTryAgain = onTryAgain, onOpen = { _, link -> onOpen(link) })
		if (several.offersItem) TextButton(onClick = onDone) { Text(stringResource(R.string.share_done)) }
		if (several.count == 1) {
			Text(
				text = stringResource(R.string.share_file_uploading_in_background_detail),
				style = MaterialTheme.typography.bodySmall,
				color = MaterialTheme.colorScheme.onSurfaceVariant,
				textAlign = TextAlign.Center,
			)
		}
	}
}

private const val FULL = 100f

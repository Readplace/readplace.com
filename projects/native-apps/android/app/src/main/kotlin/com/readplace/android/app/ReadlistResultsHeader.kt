package com.readplace.android.app

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.readplace.android.R
import com.readplace.android.core.SortChoice
import com.readplace.android.core.SortDirection

private val COUNT_INSET = 12.dp
private val SORT_INSET = 8.dp
private val PART_GAP = 8.dp

@Composable
fun ReadlistResultsHeader(presentation: ResultsHeaderPresentation, onChoose: (SortChoice) -> Unit) {
	val brand = LocalBrandColors.current
	val edge = PanelEdge(isFirst = true, isLast = false)
	Box(
		modifier = Modifier
			.fillMaxWidth()
			.padding(edge.rowInsets)
			.background(brand.border, edge.borderShape)
			.padding(edge.borderInsets)
			.background(brand.card, edge.fillShape),
	) {
		CountBesideSort(
			count = {
				presentation.count?.let { count ->
					Text(
						text = count,
						style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"),
						color = brand.textPrimary,
						modifier = Modifier.padding(start = COUNT_INSET),
					)
				}
			},
			sort = { presentation.sort?.let { SortButton(sort = it, onChoose = onChoose) } },
		)
	}
}

@Composable
private fun CountBesideSort(count: @Composable () -> Unit, sort: @Composable () -> Unit) {
	Layout(
		contents = listOf(count, sort),
		modifier = Modifier
			.fillMaxWidth()
			.heightIn(min = 48.dp),
	) { (counts, sorts), constraints ->
		val loose = constraints.copy(minWidth = 0, minHeight = 0)
		val sortPart = sorts.firstOrNull()?.measure(loose)
		val taken = sortPart?.let { it.width + PART_GAP.roundToPx() } ?: 0
		val countPart = counts.firstOrNull()
			?.takeIf { sortPart == null || it.maxIntrinsicWidth(Constraints.Infinity) + taken <= constraints.maxWidth }
			?.measure(loose)
		val height = maxOf(constraints.minHeight, sortPart?.height ?: 0, countPart?.height ?: 0)
		layout(width = constraints.maxWidth, height = height) {
			countPart?.placeRelative(x = 0, y = (height - countPart.height) / 2)
			sortPart?.placeRelative(x = constraints.maxWidth - sortPart.width, y = (height - sortPart.height) / 2)
		}
	}
}

@Composable
private fun SortButton(sort: ResultsHeaderPresentation.SortControl, onChoose: (SortChoice) -> Unit) {
	val brand = LocalBrandColors.current
	val purpose = stringResource(R.string.sort_order)
	var open by remember { mutableStateOf(false) }
	Box {
		TextButton(
			onClick = { open = !sort.isBusy },
			enabled = sort.isEnabled,
			colors = ButtonDefaults.textButtonColors(contentColor = brand.textSecondary),
			contentPadding = PaddingValues(horizontal = SORT_INSET),
			modifier = Modifier
				.heightIn(min = 48.dp)
				.semantics {
					contentDescription = purpose
					stateDescription = sort.spokenState
				},
		) {
			Row(
				modifier = Modifier.clearAndSetSemantics {},
				verticalAlignment = Alignment.CenterVertically,
				horizontalArrangement = Arrangement.spacedBy(4.dp),
			) {
				Text(text = sort.current.label, textAlign = TextAlign.End, modifier = Modifier.weight(1f, fill = false))
				if (sort.isBusy) {
					UpdatingIndicator()
				} else {
					Icon(imageVector = sort.current.direction.glyph, contentDescription = null, modifier = Modifier.size(20.dp))
				}
			}
		}
		DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
			for (choice in sort.choices) {
				DropdownMenuItem(
					text = { Text(text = choice.label) },
					onClick = {
						open = false
						if (!choice.isCurrent) onChoose(choice)
					},
					trailingIcon = if (choice.isCurrent) ({ Icon(imageVector = Glyph.CHECK, contentDescription = null) }) else null,
					modifier = Modifier.semantics { selected = choice.isCurrent },
				)
			}
		}
	}
}

private val SortDirection.glyph
	get() = when (this) {
		SortDirection.Ascending -> Glyph.ARROW_UP
		SortDirection.Descending -> Glyph.ARROW_DOWN
	}

@Composable
internal fun UpdatingIndicator() {
	CircularProgressIndicator(
		modifier = Modifier
			.size(20.dp)
			.padding(2.dp),
		color = LocalBrandColors.current.textSecondary,
		trackColor = LocalBrandColors.current.border,
		strokeWidth = 2.dp,
	)
}

@Composable
fun ReplacementFailureBanner(onTryAgain: () -> Unit, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
	Banner(
		text = stringResource(R.string.list_update_failed),
		tone = BannerTone.ERROR,
		onDismiss = onDismiss,
		modifier = modifier.semantics { liveRegion = LiveRegionMode.Polite },
		action = { ink ->
			TextButton(
				onClick = onTryAgain,
				modifier = Modifier.heightIn(min = 48.dp),
				colors = ButtonDefaults.textButtonColors(contentColor = ink),
			) {
				Text(stringResource(R.string.try_again))
			}
		},
	)
}

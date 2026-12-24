package com.readplace.android.app

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.readplace.android.R
import com.readplace.android.core.FilterDraft
import com.readplace.android.core.SirenField
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations

data class FiltersControl(val title: String, val isApplied: Boolean, val isBusy: Boolean, val isEnabled: Boolean) {
	companion object {
		fun of(state: ReadingListState, translations: Translations): FiltersControl? {
			val applied = state.findAction?.let(FilterDraft::applied) ?: return null
			return FiltersControl(
				title = if (applied.count == 0) {
					translations.text(TranslationKey.LIST_FILTERS)
				} else {
					translations.text(TranslationKey.LIST_FILTERS_COUNT, applied.count.toString())
				},
				isApplied = applied.count > 0,
				isBusy = state.pendingReplacement?.source == ReplacementSource.Filters,
				isEnabled = state.canReplaceList,
			)
		}
	}
}

@Composable
fun FindArticlesRow(search: (@Composable (Modifier) -> Unit)?, filters: (@Composable (Modifier) -> Unit)?) {
	val row = Modifier.fillMaxWidth().padding(horizontal = GUTTER, vertical = 4.dp)
	if (LocalDensity.current.fontScale >= RowTextLimits.LARGE_TEXT_SCALE) {
		Column(modifier = row, verticalArrangement = Arrangement.spacedBy(8.dp)) {
			search?.invoke(Modifier)
			filters?.invoke(Modifier)
		}
	} else {
		Row(modifier = row, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
			search?.invoke(Modifier.weight(1f))
			filters?.invoke(Modifier)
		}
	}
}

@Composable
fun FiltersButton(filters: FiltersControl, onOpen: () -> Unit, modifier: Modifier = Modifier) {
	val brand = LocalBrandColors.current
	val updating = stringResource(R.string.list_updating)
	OutlinedButton(
		onClick = { if (!filters.isBusy) onOpen() },
		enabled = filters.isEnabled,
		shape = RoundedCornerShape(10.dp),
		colors = ButtonDefaults.outlinedButtonColors(contentColor = brand.textPrimary),
		border = if (filters.isApplied) BorderStroke(2.dp, brand.textPrimary) else BorderStroke(1.dp, brand.border),
		contentPadding = PaddingValues(horizontal = 12.dp),
		modifier = modifier
			.heightIn(min = 56.dp)
			.semantics { if (filters.isBusy) stateDescription = updating },
	) {
		Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
			Text(text = filters.title)
			if (filters.isBusy) UpdatingIndicator()
		}
	}
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReadlistFilterSheet(
	draft: FilterDraft,
	clearTitle: String?,
	canApply: Boolean,
	onDismiss: () -> Unit,
	onToggle: (field: String, value: String) -> Unit,
	onClear: () -> Unit,
	onApply: () -> Unit,
) {
	ModalBottomSheet(
		onDismissRequest = onDismiss,
		sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
		containerColor = MaterialTheme.colorScheme.surface,
	) {
		FilterSheetContents(draft = draft, clearTitle = clearTitle, canApply = canApply, onToggle = onToggle, onClear = onClear, onApply = onApply)
	}
}

@Composable
fun FilterSheetContents(
	draft: FilterDraft,
	clearTitle: String?,
	canApply: Boolean,
	onToggle: (field: String, value: String) -> Unit,
	onClear: () -> Unit,
	onApply: () -> Unit,
) {
	val brand = LocalBrandColors.current
	Column(modifier = Modifier.fillMaxWidth()) {
		Text(
			text = stringResource(R.string.list_filters),
			style = MaterialTheme.typography.titleLarge,
			color = brand.textPrimary,
			modifier = Modifier
				.padding(horizontal = GUTTER, vertical = 8.dp)
				.semantics { heading() },
		)
		Column(
			modifier = Modifier
				.weight(1f, fill = false)
				.fillMaxWidth()
				.verticalScroll(rememberScrollState())
				.padding(horizontal = GUTTER, vertical = 8.dp),
			verticalArrangement = Arrangement.spacedBy(16.dp),
		) {
			for (group in draft.groups) FilterGroup(group = group, draft = draft, onToggle = { value -> onToggle(group.name, value) })
			clearTitle?.let { title ->
				ClearResultsLink(clear = ClearControl(title = title, isBusy = false, isEnabled = canApply), onClear = onClear)
			}
		}
		HorizontalDivider(color = brand.border)
		Button(
			onClick = onApply,
			enabled = canApply,
			shape = RoundedCornerShape(10.dp),
			modifier = Modifier
				.fillMaxWidth()
				.padding(GUTTER)
				.heightIn(min = 48.dp),
		) {
			Text(text = stringResource(R.string.list_filters_apply))
		}
	}
}

@Composable
private fun FilterGroup(group: SirenField, draft: FilterDraft, onToggle: (String) -> Unit) {
	Column {
		group.title?.let { title ->
			Text(
				text = title,
				style = MaterialTheme.typography.titleSmall,
				color = LocalBrandColors.current.textPrimary,
				modifier = Modifier.semantics { heading() },
			)
		}
		FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
			for (option in group.options) {
				FilterOption(title = option.title, isTicked = draft.isTicked(field = group.name, value = option.value), onToggle = { onToggle(option.value) })
			}
		}
	}
}

@Composable
private fun FilterOption(title: String, isTicked: Boolean, onToggle: () -> Unit) {
	val brand = LocalBrandColors.current
	FilterChip(
		selected = isTicked,
		onClick = onToggle,
		label = { Text(text = title) },
		leadingIcon = if (isTicked) {
			{ Icon(imageVector = Glyph.CHECK, contentDescription = null, modifier = Modifier.size(18.dp)) }
		} else {
			null
		},
		shape = RoundedCornerShape(percent = 50),
		colors = FilterChipDefaults.filterChipColors(
			labelColor = brand.textPrimary,
			selectedContainerColor = brand.surfaceSubtle,
			selectedLabelColor = brand.textPrimary,
			selectedLeadingIconColor = brand.textPrimary,
		),
		border = FilterChipDefaults.filterChipBorder(
			enabled = true,
			selected = isTicked,
			borderColor = brand.border,
			selectedBorderColor = brand.textPrimary,
			selectedBorderWidth = 2.dp,
		),
	)
}

package com.readplace.android.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.readplace.android.R
import com.readplace.android.core.ReadlistQuery

data class SearchControl(val title: String, val text: String, val isBusy: Boolean, val isEnabled: Boolean) {
	companion object {
		fun of(state: ReadingListState): SearchControl? {
			val title = state.findAction?.let(ReadlistQuery::textField)?.title ?: return null
			return SearchControl(
				title = title,
				text = state.searchText,
				isBusy = state.pendingReplacement?.source == ReplacementSource.Search,
				isEnabled = state.canReplaceList,
			)
		}
	}
}

data class ClearControl(val title: String, val isBusy: Boolean, val isEnabled: Boolean) {
	companion object {
		fun of(state: ReadingListState): ClearControl? {
			val clear = state.findArticles?.clear ?: return null
			return ClearControl(
				title = clear.title,
				isBusy = state.pendingReplacement?.source == ReplacementSource.Clear,
				isEnabled = state.canReplaceList,
			)
		}
	}
}

sealed interface ListBody {
	data class NoMatch(val title: String) : ListBody

	data object Loading : ListBody

	data object Empty : ListBody

	data object Articles : ListBody

	companion object {
		fun of(state: ReadingListState): ListBody {
			val noMatches = state.findArticles?.noMatchesTitle
			return when {
				noMatches != null -> NoMatch(noMatches)
				state.articles.isNotEmpty() -> Articles
				state.isLoading -> Loading
				else -> Empty
			}
		}
	}
}

@Composable
fun ReadlistSearchField(
	search: SearchControl,
	onType: (String) -> Unit,
	onSubmit: () -> Unit,
	onClearText: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val brand = LocalBrandColors.current
	val updating = stringResource(R.string.list_updating)
	OutlinedTextField(
		value = search.text,
		onValueChange = onType,
		enabled = search.isEnabled,
		readOnly = search.isBusy,
		singleLine = true,
		placeholder = { Text(text = search.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
		leadingIcon = {
			if (search.isBusy) {
				UpdatingIndicator()
			} else {
				Icon(imageVector = Glyph.MAGNIFYING_GLASS, contentDescription = null, modifier = Modifier.size(20.dp))
			}
		},
		trailingIcon = if (search.text.isEmpty() || search.isBusy) {
			null
		} else {
			{
				IconButton(onClick = onClearText, enabled = search.isEnabled) {
					Icon(imageVector = Glyph.CLOSE_CIRCLE, contentDescription = stringResource(R.string.search_clear_text), modifier = Modifier.size(20.dp))
				}
			}
		},
		keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
		keyboardActions = KeyboardActions(onSearch = { onSubmit() }),
		shape = RoundedCornerShape(10.dp),
		colors = OutlinedTextFieldDefaults.colors(
			focusedBorderColor = brand.textPrimary,
			unfocusedBorderColor = brand.border,
			disabledBorderColor = brand.border,
			cursorColor = brand.textPrimary,
			focusedLeadingIconColor = brand.textSecondary,
			unfocusedLeadingIconColor = brand.textSecondary,
			focusedTrailingIconColor = brand.textSecondary,
			unfocusedTrailingIconColor = brand.textSecondary,
			focusedPlaceholderColor = brand.textSecondary,
			unfocusedPlaceholderColor = brand.textSecondary,
		),
		modifier = modifier
			.fillMaxWidth()
			.semantics {
				contentDescription = search.title
				if (search.isBusy) stateDescription = updating
			},
	)
}

@Composable
fun ClearResultsLink(clear: ClearControl, onClear: () -> Unit) {
	val updating = stringResource(R.string.list_updating)
	TextButton(
		onClick = { if (!clear.isBusy) onClear() },
		enabled = clear.isEnabled,
		colors = brandTextButtonColors(),
		contentPadding = PaddingValues(vertical = 8.dp),
		modifier = Modifier
			.heightIn(min = 48.dp)
			.semantics { if (clear.isBusy) stateDescription = updating },
	) {
		Text(text = clear.title, modifier = Modifier.weight(1f, fill = false))
		if (clear.isBusy) UpdatingIndicator()
	}
}

@Composable
fun NoMatches(title: String, clear: ClearControl?, onClear: () -> Unit) {
	CentredScroll {
		Text(text = title, style = MaterialTheme.typography.titleMedium, color = LocalBrandColors.current.textPrimary, textAlign = TextAlign.Center)
		clear?.let { ClearResultsLink(clear = it, onClear = onClear) }
	}
}

@Composable
fun CentredScroll(content: @Composable () -> Unit) {
	Column(
		modifier = Modifier
			.fillMaxSize()
			.verticalScroll(rememberScrollState())
			.padding(40.dp),
		verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
		horizontalAlignment = Alignment.CenterHorizontally,
	) {
		content()
	}
}

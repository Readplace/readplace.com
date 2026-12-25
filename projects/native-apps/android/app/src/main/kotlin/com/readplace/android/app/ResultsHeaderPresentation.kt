package com.readplace.android.app

import com.readplace.android.core.SortChoice
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations

data class ResultsHeaderPresentation(val count: String?, val sort: SortControl?) {
	data class SortControl(
		val current: SortChoice,
		val choices: List<SortChoice>,
		val spokenState: String,
		val isBusy: Boolean,
		val isEnabled: Boolean,
	)

	companion object {
		fun of(state: ReadingListState, translations: Translations): ResultsHeaderPresentation? {
			if (state.articles.isEmpty() || state.showsStoredCopy) return null
			val sort = sortControl(state, translations)
			return if (state.totalLabel == null && sort == null) null else ResultsHeaderPresentation(count = state.totalLabel, sort = sort)
		}

		fun announcement(state: ReadingListState): String =
			state.findArticles?.noMatchesTitle ?: listOfNotNull(state.sortChoices.firstOrNull { it.isCurrent }?.label, state.totalLabel).joinToString(", ")

		private fun sortControl(state: ReadingListState, translations: Translations): SortControl? {
			val current = state.sortChoices.firstOrNull { it.isCurrent } ?: return null
			val isBusy = state.pendingReplacement?.source == ReplacementSource.Sort
			return SortControl(
				current = current,
				choices = state.sortChoices,
				spokenState = if (isBusy) translations.text(TranslationKey.LIST_UPDATING) else current.label,
				isBusy = isBusy,
				isEnabled = state.canReplaceList,
			)
		}
	}
}

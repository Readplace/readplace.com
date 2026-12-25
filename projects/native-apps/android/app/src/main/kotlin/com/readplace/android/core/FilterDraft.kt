package com.readplace.android.core

data class FilterDraft(val groups: List<SirenField>, val choices: Map<String, Set<String>>) {
	val count: Int get() = choices.values.sumOf { it.size }

	fun isTicked(field: String, value: String): Boolean = value in choices[field].orEmpty()

	fun toggled(field: String, value: String): FilterDraft {
		val ticked = choices[field].orEmpty()
		return copy(choices = choices + (field to if (value in ticked) ticked - value else ticked + value))
	}

	fun differsFrom(applied: FilterDraft): Boolean = ticks != applied.ticks

	private val ticks: Map<String, Set<String>> get() = choices.filterValues { it.isNotEmpty() }

	companion object {
		fun applied(action: SirenAction): FilterDraft? {
			val groups = ReadlistQuery.choiceFields(action)
			return if (groups.isEmpty()) null else FilterDraft(groups = groups, choices = ReadlistQuery.appliedChoices(action))
		}
	}
}

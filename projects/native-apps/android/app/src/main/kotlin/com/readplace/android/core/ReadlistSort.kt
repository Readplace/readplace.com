package com.readplace.android.core

enum class SortDirection(val wire: String) {
	Ascending("asc"),
	Descending("desc"),
}

data class SortChoice(
	val label: String,
	val direction: SortDirection,
	val href: String,
	val isCurrent: Boolean,
)

object ReadlistSort {
	private const val OTHER_REL = "sort"

	fun choices(entries: List<ReadlistSortEntry>, baseUrl: String): List<SortChoice> {
		val usable = entries.mapNotNull { choice(entry = it, baseUrl = baseUrl) }
		val current = usable.firstOrNull { it.isCurrent } ?: return emptyList()
		return if (usable.any { it.direction != current.direction }) usable else emptyList()
	}

	private fun choice(entry: ReadlistSortEntry, baseUrl: String): SortChoice? {
		val direction = SortDirection.entries.firstOrNull { it.wire == entry.order }
		val isUsable = entry.label.isNotBlank() && entry.rel in listOf(CURRENT_REL, OTHER_REL) && Href.resolve(entry.href, baseUrl) != null
		if (direction == null || !isUsable) return null
		return SortChoice(label = entry.label, direction = direction, href = entry.href, isCurrent = entry.rel == CURRENT_REL)
	}
}

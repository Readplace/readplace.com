package com.readplace.android.app

enum class ReplacementSource {
	Sort,
	Search,
	Clear,
	Filters,
}

data class ListReplacement(val href: String, val source: ReplacementSource)

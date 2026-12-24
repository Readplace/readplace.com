package com.readplace.android.app

enum class ReplacementSource {
	Sort,
	Search,
	Clear,
}

data class ListReplacement(val href: String, val source: ReplacementSource)

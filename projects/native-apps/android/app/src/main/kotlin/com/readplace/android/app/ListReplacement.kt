package com.readplace.android.app

enum class ReplacementSource {
	Sort,
}

data class ListReplacement(val href: String, val source: ReplacementSource)

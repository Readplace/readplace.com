package com.readplace.android.app

import com.readplace.android.core.Article
import com.readplace.android.core.FilterDraft
import com.readplace.android.core.SirenAction
import com.readplace.android.core.SirenField
import com.readplace.android.core.SirenFieldOption

fun sampleArticle(id: String): Article =
	Article(
		id = id,
		url = "https://example.com/$id",
		title = "A long read about tides",
		siteName = "Example",
		excerpt = "An excerpt long enough to wrap onto a second line in the row so the layout shows its real height.",
		imageUrl = null,
		readTimeLabel = "~6 min read",
		isRead = false,
		savedAt = null,
		actions = emptyList(),
		links = emptyList(),
		readHref = "/queue/$id/view",
		processing = null,
		notice = null,
		contentVersion = null,
	)

fun sampleFilters(ticked: Set<String>): FilterDraft {
	fun group(name: String, title: String, vararg options: Pair<String, String>) =
		SirenField(
			name = name,
			type = "checkbox",
			value = null,
			title = title,
			options = options.map { (value, label) -> SirenFieldOption(value = value, title = label, selected = value in ticked) },
		)
	val fields = listOf(
		group("time", "Reading time", "under-5" to "Under 5 min", "5-10" to "5–10 min", "10-20" to "10–20 min", "20-plus" to "20+ min"),
		group("saved", "Saved date", "today" to "Today", "week" to "This week", "month" to "This month", "older" to "Older"),
	)
	return checkNotNull(FilterDraft.applied(SirenAction(name = "find-articles", href = "/queue", method = "GET", title = null, type = null, fields = fields)))
}

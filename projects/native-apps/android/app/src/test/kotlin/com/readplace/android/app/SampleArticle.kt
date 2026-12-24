package com.readplace.android.app

import com.readplace.android.core.Article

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

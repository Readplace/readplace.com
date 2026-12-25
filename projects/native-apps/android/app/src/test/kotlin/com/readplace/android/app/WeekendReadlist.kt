package com.readplace.android.app

import com.readplace.android.RecordingServer.Record
import com.readplace.android.RecordingServer.Stub
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl

class WeekendReadlist(private val answers: Map<String, (Record) -> Stub> = emptyMap(), private val home: String = WEEKEND) : (Record) -> Stub {
	override fun invoke(record: Record): Stub =
		answers[record.target]?.invoke(record) ?: when {
			record.target == "/" -> page(WEEKEND, home)
			record.target.startsWith("/queue") -> page(record.target, home)
			else -> Stub.json(404, "{}")
		}

	companion object {
		const val WEEKEND = "/queue?readlist=weekend"
		const val UNREAD = "$WEEKEND&status=unread"
		const val READ = "$WEEKEND&status=read"
		const val FILTERS = "time=under-5&saved=week"
		const val FILTERED = "$UNREAD&find=articles&$FILTERS"
		const val SEARCHED = "$UNREAD&find=articles&q=rust"
		private const val AT = "at=2026-12-24T09%3A00%3A00.000Z"
		private val APPLIED = listOf("q", "time", "saved")

		fun page(target: String, home: String = WEEKEND, ids: List<String>? = null, actions: String? = null, isLast: Boolean = false): Stub {
			val asked = "https://readplace.test$target".toHttpUrl()
			val query = asked.queryParameter("q")
			val hasFilters = asked.queryParameterValues("time").isNotEmpty() || asked.queryParameterValues("saved").isNotEmpty()
			val hasResults = query != null || hasFilters
			val number = asked.queryParameter("page")?.toInt() ?: 1
			val prefix = if (hasResults) "m" else "a"
			val shown = ids ?: when {
				query == NOTHING -> emptyList()
				number < 3 -> listOf("$prefix${number * 2 - 1}", "$prefix${number * 2}")
				else -> listOf("$prefix${number * 2 - 1}")
			}
			val status = asked.queryParameter("status") ?: "unread"
			val list = asked.keeping("readlist", "queue", "scope").with("status" to status)
			val found = asked.adding(list, listOf("order", "find") + APPLIED)
			val plainList = asked.keeping("readlist", "queue", "scope")
			val next = if (number < 3 && query != NOTHING && !isLast) """, { "rel": ["next"], "href": "${found.target}&$AT&page=${number + 1}" }""" else ""
			return Stub.json(
				200,
				"""
				{
					"class": ["collection", "articles"],
					"properties": {
						"total": { "label": "${if (hasResults) 5 else 41} Saved Articles" },
						"sort": [${sort(found)}],
						"tabs": [${tab(found, "To Read", "unread", status)}, ${tab(found, "Read", "read", status)}],
						"readlists": [${readlists(asked, plainList.target, hasFilters)}],
						"browseReadlists": [${readlists(asked, plainList.target, hasFilters)}]
						${if (hasResults) ", \"findArticles\": ${applied(asked, list, query, hasFilters)}" else ""}
					},
					"entities": [${shown.joinToString(",") { article(it, found.encodedQuery.orEmpty()) }}],
					"links": [
						{ "rel": ["self"], "href": "${found.target}&$AT" },
						{ "rel": ["root"], "href": "/queue" },
						{ "rel": ["home"], "href": "$home" }$next
					],
					"actions": [${actions ?: findAction(asked, status)}]
				}
				""",
			)
		}

		const val NOTHING = "zebra"

		fun findAction(target: String): String = findAction("https://readplace.test$target".toHttpUrl(), "unread")

		private fun findAction(asked: HttpUrl, status: String): String {
			fun hidden(name: String): String =
				asked.queryParameter(name)?.let { """{ "name": "$name", "type": "hidden", "value": "$it" },""" }.orEmpty()
			fun option(field: String, value: String, title: String): String =
				"""{ "value": "$value", "title": "$title", "selected": ${value in asked.queryParameterValues(field)} }"""
			val text = asked.queryParameter("q")?.let { """, "value": "$it"""" }.orEmpty()
			return """
				{ "name": "find-articles", "href": "/queue", "method": "GET", "fields": [
					{ "name": "find", "type": "hidden", "value": "articles" },
					${hidden("readlist")} ${hidden("queue")} ${hidden("scope")} ${hidden("order")}
					{ "name": "status", "type": "hidden", "value": "$status" },
					{ "name": "q", "type": "search", "title": "Search articles or sources"$text },
					{ "name": "time", "type": "checkbox", "title": "Reading time", "options": [
						${option("time", "under-5", "Under 5 min")}, ${option("time", "5-10", "5–10 min")},
						${option("time", "10-20", "10–20 min")}, ${option("time", "20-plus", "20+ min")}
					] },
					{ "name": "saved", "type": "checkbox", "title": "Saved date", "options": [
						${option("saved", "today", "Today")}, ${option("saved", "week", "This week")},
						${option("saved", "month", "This month")}, ${option("saved", "older", "Older")}
					] }
				] }
			"""
		}

		private fun applied(asked: HttpUrl, list: HttpUrl, query: String?, hasFilters: Boolean): String {
			val title = if (query != null && hasFilters) "Clear search and filters" else if (hasFilters) "Clear filters" else "Clear search"
			val plain = asked.adding(list, listOf("order"))
			val withFilters = if (hasFilters) asked.adding(plain, listOf("find", "time", "saved")) else plain
			val withText = if (query != null) asked.adding(plain, listOf("find", "q")) else plain
			return listOfNotNull(
				""""clear": { "title": "$title", "href": "${plain.target}" }""",
				if (query != null) """"clearSearch": { "title": "Clear search", "href": "${withFilters.target}" }""" else null,
				if (hasFilters) """"clearFilters": { "title": "Clear filters", "href": "${withText.target}" }""" else null,
				if (query == NOTHING) """"noMatches": { "title": "No matching articles" }""" else null,
			).joinToString(prefix = "{", postfix = "}")
		}

		private fun sort(found: HttpUrl): String {
			val current = found.queryParameter("order") ?: "desc"
			return listOf("Newest first" to "desc", "Oldest first" to "asc").joinToString { (label, order) ->
				val rel = if (order == current) "current" else "sort"
				"""{ "label": "$label", "rel": "$rel", "order": "$order", "href": "${found.with("order" to order).target}" }"""
			}
		}

		private fun tab(found: HttpUrl, label: String, status: String, current: String): String {
			val rel = if (status == current) "current" else "tab"
			return """{ "label": "$label", "rel": "$rel", "href": "${found.with("status" to status).target}" }"""
		}

		private fun readlists(asked: HttpUrl, current: String, hasFilters: Boolean): String =
			listOf("All" to "/queue", "Hand Picked" to "/queue?scope=hand-picked", "Weekend" to WEEKEND).joinToString { (label, plain) ->
				val address = "https://readplace.test$plain".toHttpUrl()
				val kept = if (hasFilters) asked.adding(address, listOf("find", "time", "saved")) else address
				val rel = if (plain == current) "current" else "readlist"
				val hasResults = asked.queryParameter("find") != null
				val plainHref = if (hasResults) """, "plainHref": "$plain"""" else ""
				"""{ "label": "$label", "rel": "$rel", "href": "${kept.target}"$plainHref }"""
			}

		private fun article(id: String, context: String): String =
			"""
			{
				"class": ["article"],
				"rel": ["item"],
				"properties": { "id": "$id", "url": "https://example.com/$id", "title": "Title $id", "status": "unread", "contentState": "available" },
				"links": [{ "rel": ["read"], "href": "/queue/$id/view" }],
				"actions": [{ "name": "update-status", "title": "Mark as read", "href": "/queue/$id/status?$context", "method": "POST", "type": "application/x-www-form-urlencoded", "fields": [{ "name": "status", "type": "text", "value": "read" }] }]
			}
			"""

		private val HttpUrl.target: String get() = encodedPath + encodedQuery?.let { "?$it" }.orEmpty()

		private fun HttpUrl.keeping(vararg names: String): HttpUrl = adding(newBuilder().query(null).build(), names.toList())

		private fun HttpUrl.adding(to: HttpUrl, names: List<String>): HttpUrl {
			val built = to.newBuilder()
			for (name in names) for (value in queryParameterValues(name)) built.addQueryParameter(name, value)
			return built.build()
		}

		private fun HttpUrl.with(pair: Pair<String, String>): HttpUrl {
			val built = newBuilder().query(null)
			for (index in 0 until querySize) {
				val name = queryParameterName(index)
				built.addQueryParameter(name, if (name == pair.first) pair.second else queryParameterValue(index))
			}
			if (queryParameter(pair.first) == null) built.addQueryParameter(pair.first, pair.second)
			return built.build()
		}
	}
}

internal val Record.target: String get() = path + request.url.encodedQuery?.let { "?$it" }.orEmpty()

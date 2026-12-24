package com.readplace.android.core

import org.junit.Assert.assertEquals
import org.junit.Test

class ReadlistSortTest {
	private val oldest = ReadlistSortEntry(label = "Oldest first", rel = "sort", order = "asc", href = "/sample/r8?part=one&part=two&key=a%2Fb")
	private val newest = ReadlistSortEntry(label = "Newest first", rel = "current", order = "desc", href = "/sample/r9")

	private fun choices(vararg entries: ReadlistSortEntry): List<SortChoice> =
		ReadlistSort.choices(entries = entries.toList(), baseUrl = "https://readplace.com")

	@Test
	fun `sort choices keep the server's order and hrefs`() {
		assertEquals(
			listOf(
				SortChoice(label = "Oldest first", direction = SortDirection.Ascending, href = "/sample/r8?part=one&part=two&key=a%2Fb", isCurrent = false),
				SortChoice(label = "Newest first", direction = SortDirection.Descending, href = "/sample/r9", isCurrent = true),
			),
			choices(oldest, newest),
		)
	}

	@Test
	fun `a sort entry with an unknown scheme is dropped`() {
		assertEquals(
			listOf("Oldest first", "Newest first"),
			choices(oldest, newest, oldest.copy(label = "Elsewhere", href = "gopher://example.org/asc")).map { it.label },
		)
	}

	@Test
	fun `a sort entry with no label, an unknown relation or an unknown order is dropped`() {
		assertEquals(
			listOf("Oldest first", "Newest first"),
			choices(
				oldest,
				newest,
				oldest.copy(label = " "),
				oldest.copy(label = "Related", rel = "related"),
				oldest.copy(label = "Shuffled", order = "random"),
			).map { it.label },
		)
	}

	@Test
	fun `a sort needs the current entry and another order`() {
		val menus = listOf(
			choices(oldest, newest.copy(label = "")),
			choices(oldest),
			choices(newest),
			choices(newest, oldest.copy(order = "desc")),
		)

		assertEquals(List(4) { emptyList<SortChoice>() }, menus)
	}
}

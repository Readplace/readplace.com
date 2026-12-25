package com.readplace.android.app

import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.SortChoice
import com.readplace.android.core.SortDirection
import org.junit.Assert.assertEquals
import org.junit.Test

class ResultsHeaderPresentationTest {
	private val newest = SortChoice(label = "Newest first", direction = SortDirection.Descending, href = "/sample/r9", isCurrent = true)
	private val oldest = SortChoice(label = "Oldest first", direction = SortDirection.Ascending, href = "/sample/r8", isCurrent = false)

	private val loaded = ReadingListState(
		articles = listOf(sampleArticle("a1"), sampleArticle("a2")),
		hasMore = true,
		holdsPage = true,
		totalLabel = "41 Saved Articles",
		sortChoices = listOf(newest, oldest),
		collectionAffordances = emptyList(),
		readerBaseUrl = "https://readplace.test",
	)

	private fun header(state: ReadingListState): ResultsHeaderPresentation? = ResultsHeaderPresentation.of(state, EnUsTranslations)

	@Test
	fun `two loaded of 41 shows the server's count`() {
		assertEquals("41 Saved Articles", header(loaded)?.count)
	}

	@Test
	fun `a capped count is shown as sent`() {
		assertEquals("9999+ Saved Articles", header(loaded.copy(totalLabel = "9999+ Saved Articles"))?.count)
	}

	@Test
	fun `count or sort can stand alone`() {
		val countOnly = header(loaded.copy(sortChoices = emptyList()))
		val sortOnly = header(loaded.copy(totalLabel = null))

		assertEquals(ResultsHeaderPresentation(count = "41 Saved Articles", sort = null), countOnly)
		assertEquals(null to "Newest first", sortOnly?.count to sortOnly?.sort?.current?.label)
	}

	@Test
	fun `an empty list or a stored copy has no header`() {
		val withoutHeader = listOf(
			loaded.copy(articles = emptyList()),
			loaded.copy(showsStoredCopy = true),
			loaded.copy(totalLabel = null, sortChoices = emptyList()),
		)

		assertEquals(listOf(null, null, null), withoutHeader.map(::header))
	}

	@Test
	fun `a pending sort is busy`() {
		val idle = header(loaded)?.sort
		val pending = header(loaded.copy(pendingReplacement = ListReplacement(href = "/sample/r8", source = ReplacementSource.Sort)))?.sort

		assertEquals(false to "Newest first", idle?.isBusy to idle?.spokenState)
		assertEquals(true to "Updating the list", pending?.isBusy to pending?.spokenState)
	}

	@Test
	fun `the sort is off while the list is offline`() {
		assertEquals(listOf(true, false), listOf(loaded, loaded.copy(isOffline = true)).map { header(it)?.sort?.isEnabled })
	}

	@Test
	fun `the announcement holds only what exists`() {
		assertEquals(
			listOf("Newest first, 41 Saved Articles", "Newest first", "41 Saved Articles", ""),
			listOf(
				loaded,
				loaded.copy(totalLabel = null),
				loaded.copy(sortChoices = emptyList()),
				loaded.copy(totalLabel = null, sortChoices = emptyList()),
			).map(ResultsHeaderPresentation::announcement),
		)
	}
}

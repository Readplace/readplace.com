package com.readplace.android.core

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SavedListTest {
	private val list = SavedList(
		href = "/queue?readlist=weekend&status=unread&find=articles&q=rust",
		pagesHeld = 3,
		place = SavedPlace(articleId = "m4", offset = 12),
		openArticleId = "m4",
		unsentText = "rust async",
		filterDraft = mapOf("time" to setOf("under-5")),
		unappliedChoices = mapOf("saved" to setOf("week")),
	)

	@Test
	fun `a record survives a round trip`() {
		val before = SavedListHolder(null)
		before.recorder().record(list)

		assertEquals(list, SavedListHolder(before.encoded()).recorder().restored)
	}

	@Test
	fun `a damaged string is no record`() {
		assertNull(SavedListHolder("{\"href\":").recorder().restored)
		assertNull(SavedListHolder("{}").encoded())
	}

	@Test
	fun `a recorder from before a clear writes nothing`() {
		val holder = SavedListHolder(null)
		val earlier = holder.recorder()
		holder.clear()

		earlier.record(list)
		val afterEarlier = holder.encoded()
		holder.recorder().record(list)

		assertNull(afterEarlier)
		assertEquals(list, holder.recorder().restored)
	}

	@Test
	fun `a session that ends signed out leaves no record`() = runTest {
		val holder = SavedListHolder(null)
		holder.recorder().record(list)

		holder.clearWhenSignedOut(flowOf(true, false))

		assertNull(holder.encoded())
	}

	@Test
	fun `every signed-out value clears the record, the first included`() = runTest(UnconfinedTestDispatcher()) {
		val before = SavedListHolder(null)
		before.recorder().record(list)
		val isLoggedIn = MutableStateFlow(false)
		val holder = SavedListHolder(before.encoded())
		backgroundScope.launch { holder.clearWhenSignedOut(isLoggedIn) }
		val atStart = holder.encoded()

		isLoggedIn.value = true
		holder.recorder().record(list)
		val signedIn = holder.recorder().restored
		isLoggedIn.value = false

		assertEquals(listOf(null, list, null), listOf(atStart, signedIn, holder.recorder().restored))
	}
}

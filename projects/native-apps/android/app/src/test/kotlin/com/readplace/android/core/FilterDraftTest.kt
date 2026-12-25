package com.readplace.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FilterDraftTest {
	private fun group(name: String, vararg options: Pair<String, Boolean>): SirenField =
		SirenField(
			name = name,
			type = "checkbox",
			value = null,
			title = name,
			options = options.map { (value, selected) -> SirenFieldOption(value = value, title = value, selected = selected) },
		)

	private fun action(vararg fields: SirenField): SirenAction =
		SirenAction(name = "find-articles", href = "/queue", method = "GET", title = null, type = null, fields = fields.toList())

	private val time = group("time", "under-5" to true, "5-10" to false, "10-20" to false)
	private val saved = group("saved", "today" to false, "week" to false)

	private fun sent(action: SirenAction, draft: FilterDraft): String? =
		ReadlistQuery.href(action = action, text = "", choices = draft.choices, baseUrl = "https://readplace.test")?.substringAfter("?")

	@Test
	fun `three choices give three pairs in order`() {
		val action = action(time, saved)

		val draft = checkNotNull(FilterDraft.applied(action))
			.toggled(field = "saved", value = "week")
			.toggled(field = "time", value = "10-20")

		assertEquals("time=under-5&time=10-20&saved=week", sent(action, draft))
		assertEquals(3, draft.count)
	}

	@Test
	fun `an unknown group is shown and sent`() {
		val action = action(time, group("language", "en" to false, "fr" to false))

		val draft = checkNotNull(FilterDraft.applied(action)).toggled(field = "language", value = "fr")

		assertEquals(listOf("time", "language"), draft.groups.map { it.name })
		assertEquals("time=under-5&language=fr", sent(action, draft))
	}

	@Test
	fun `ticking and unticking returns to the applied choices`() {
		val applied = checkNotNull(FilterDraft.applied(action(time, saved)))
		val ticked = applied.toggled(field = "saved", value = "week")
		val back = ticked.toggled(field = "saved", value = "week")

		assertEquals(listOf(true, false), listOf(ticked, back).map { it.differsFrom(applied) })
		assertEquals(listOf(true, false), listOf(ticked, back).map { it.isTicked(field = "saved", value = "week") })
	}

	@Test
	fun `an action without choices offers no filters`() {
		assertNull(FilterDraft.applied(action(SirenField(name = "find", type = "hidden", value = "articles"), group("time"))))
	}
}

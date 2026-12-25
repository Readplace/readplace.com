package com.readplace.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReadlistQueryTest {
	private val find = SirenField(name = "find", type = "hidden", value = "articles")
	private val weekend = SirenField(name = "readlist", type = "hidden", value = "weekend")
	private val text = SirenField(name = "q", type = "search", value = null, title = "Search articles or sources")
	private val time = SirenField(
		name = "time",
		type = "checkbox",
		value = null,
		title = "Reading time",
		options = listOf("under-5", "5-10", "20-plus").map { SirenFieldOption(value = it, title = it, selected = it == "under-5") },
	)

	private fun action(vararg fields: SirenField, href: String? = "/queue"): SirenAction =
		SirenAction(name = "find-articles", href = href, method = "GET", title = null, type = null, fields = fields.toList())

	private fun href(action: SirenAction, typed: String = "", choices: Map<String, Set<String>> = emptyMap()): String? =
		ReadlistQuery.href(action = action, text = typed, choices = choices, baseUrl = "https://readplace.test")?.removePrefix("https://readplace.test")

	@Test
	fun `a plus is escaped`() {
		assertEquals("/queue?find=articles&readlist=weekend&q=C%2B%2B", href(action(find, weekend, text), typed = "C++"))
	}

	@Test
	fun `reserved and accented text is escaped`() {
		assertEquals("/queue?q=Caf%C3%A9%20%26%20R%2BD%20100%25", href(action(text), typed = " Café & R+D 100% "))
	}

	@Test
	fun `two times give two pairs`() {
		assertEquals(
			"/queue?find=articles&q=rust&time=under-5&time=20-plus",
			href(action(find, text, time), typed = "rust", choices = mapOf("time" to setOf("20-plus", "under-5"))),
		)
	}

	@Test
	fun `each place field is sent`() {
		val places = listOf(
			SirenField(name = "queue", type = "hidden", value = "work"),
			SirenField(name = "scope", type = "hidden", value = "hand-picked"),
		)

		assertEquals(
			listOf("/queue?queue=work&q=a", "/queue?scope=hand-picked&q=a", "/queue?q=a"),
			places.map { href(action(it, text), typed = "a") } + href(action(text), typed = "a"),
		)
	}

	@Test
	fun `an unknown field type is skipped`() {
		val unknown = SirenField(name = "near", type = "range", value = "5")

		assertEquals("/queue?find=articles&q=a", href(action(find, unknown, text), typed = "a"))
	}

	@Test
	fun `an href keeps its query`() {
		assertEquals("/queue?view=compact&find=articles&q=a", href(action(find, text, href = "/queue?view=compact"), typed = "a"))
	}

	@Test
	fun `a blank text sends no pair`() {
		assertEquals("/queue?find=articles", href(action(find, text), typed = "  "))
	}

	@Test
	fun `an address the app cannot follow gives no href`() {
		assertNull(href(action(find, href = null)))
		assertNull(href(action(find, href = "ftp://readplace.test/queue")))
	}

	@Test
	fun `the applied choices are the options the server marked`() {
		assertEquals(mapOf("time" to setOf("under-5")), ReadlistQuery.appliedChoices(action(find, text, time)))
	}
}

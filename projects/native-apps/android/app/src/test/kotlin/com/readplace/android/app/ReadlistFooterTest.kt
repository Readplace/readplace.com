package com.readplace.android.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createComposeRule
import com.readplace.android.testing.ComposeHostActivityRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ReadlistFooterTest {
	@get:Rule(order = 0)
	val host = ComposeHostActivityRule()

	@get:Rule(order = 1)
	val compose = createComposeRule()

	private var identity by mutableStateOf(FooterIdentity(nextHref = "/sample/p7", settles = 0))
	private val asked = mutableListOf<FooterIdentity>()

	private fun show(vararg identities: FooterIdentity): List<FooterIdentity> {
		compose.mainClock.autoAdvance = false
		compose.setContent { ReadlistFooter(identity = identity, onLoadMore = { asked += identity }) }
		for (next in identities) {
			identity = next
			compose.waitForIdle()
			compose.mainClock.advanceTimeBy(100)
		}
		return asked
	}

	@Test
	fun `the footer asks once for a new next page`() {
		val first = FooterIdentity(nextHref = "/sample/p7", settles = 0)
		val second = FooterIdentity(nextHref = "/sample/p8", settles = 0)

		assertEquals(listOf(first, second), show(first, second, second.copy()))
	}

	@Test
	fun `the footer asks again after a failed replacement`() {
		val before = FooterIdentity(nextHref = "/sample/p7", settles = 0)
		val settled = FooterIdentity(nextHref = "/sample/p7", settles = 1)

		assertEquals(listOf(before, settled), show(before, settled))
	}
}

package com.readplace.android.app

import org.junit.Assert.assertEquals
import org.junit.Test

class SettingsNavigationTest {
	private val start = "https://readplace.com/newsletters?platform=android&shell=app"

	private fun decide(
		url: String,
		isMainFrame: Boolean = true,
		isLinkActivated: Boolean = false,
	): ReaderNavigationDecision = SettingsNavigation.decide(
		start = start,
		url = url,
		isMainFrame = isMainFrame,
		isLinkActivated = isLinkActivated,
		currentUrl = start,
	)

	private fun decideTappedAndNot(url: String): List<ReaderNavigationDecision> =
		listOf(decide(url, isLinkActivated = true), decide(url, isLinkActivated = false))

	@Test
	fun `the app's close and logout links keep their meaning`() {
		assertEquals(
			listOf(ReaderNavigationDecision.Close, ReaderNavigationDecision.Logout),
			listOf(decide("readplace://reader/close"), decide("readplace://account/logout")),
		)
	}

	@Test
	fun `any other link of the app's scheme is cancelled`() {
		val links = listOf("readplace://unknown/page?url=x", "READPLACE://reader/open", "readplace://unknown/a b")
		assertEquals(links.map { ReaderNavigationDecision.Cancel }, links.map { decide(it) })
	}

	@Test
	fun `a frame inside the page is decided as in the reader`() {
		assertEquals(ReaderNavigationDecision.Allow, decide("https://player.example.org/embed", isMainFrame = false))
		assertEquals(
			ReaderNavigationDecision.OpenExternally("https://readplace.com/newsletters?shell=app"),
			decide("https://readplace.com/newsletters?shell=app", isMainFrame = false, isLinkActivated = true),
		)
	}

	@Test
	fun `a jump inside the page on screen stays, tapped or not`() {
		assertEquals(
			listOf(ReaderNavigationDecision.Allow, ReaderNavigationDecision.Allow),
			decideTappedAndNot("$start#create-readlist"),
		)
	}

	@Test
	fun `our own page with the marker stays in the sheet, tapped or not`() {
		assertEquals(
			listOf(ReaderNavigationDecision.Allow, ReaderNavigationDecision.Allow),
			decideTappedAndNot("https://READPLACE.com:443/queue/queues/work/preferences?shell=app&tab=1"),
		)
	}

	@Test
	fun `our own page without the marker opens in the browser when tapped`() {
		assertEquals(
			ReaderNavigationDecision.OpenExternally("https://readplace.com/privacy"),
			decide("https://readplace.com/privacy", isLinkActivated = true),
		)
	}

	@Test
	fun `another site opens in the browser when tapped`() {
		assertEquals(
			ReaderNavigationDecision.OpenExternally("https://example.org/help?shell=app"),
			decide("https://example.org/help?shell=app", isLinkActivated = true),
		)
	}

	@Test
	fun `our own page without the marker still shows when nothing was tapped`() {
		assertEquals(ReaderNavigationDecision.Allow, decide("https://readplace.com/login?return=%2Fnewsletters"))
	}

	@Test
	fun `another site is cancelled when nothing was tapped`() {
		assertEquals(
			listOf(ReaderNavigationDecision.Cancel, ReaderNavigationDecision.Cancel),
			listOf(decide("https://example.org/"), decide("http://readplace.com/newsletters?shell=app")),
		)
	}

	@Test
	fun `the marker inside another value does not count`() {
		val url = "https://readplace.com/login?next=shell%3Dapp&othershell=app"
		assertEquals(ReaderNavigationDecision.OpenExternally(url), decide(url, isLinkActivated = true))
	}

	@Test
	fun `an address of another kind is decided as in the reader`() {
		assertEquals(
			listOf(ReaderNavigationDecision.OpenExternally("mailto:help@example.org"), ReaderNavigationDecision.Allow),
			decideTappedAndNot("mailto:help@example.org"),
		)
	}
}

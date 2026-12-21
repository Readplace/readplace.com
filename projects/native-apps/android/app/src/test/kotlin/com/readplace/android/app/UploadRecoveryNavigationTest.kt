package com.readplace.android.app

import org.junit.Assert.assertEquals
import org.junit.Test

class UploadRecoveryNavigationTest {
	private val start = "https://readplace.com/upload?utm_source=app-card&utm_medium=internal&utm_content=failed-card&shell=app"

	private fun decide(
		url: String,
		isMainFrame: Boolean = true,
		isLinkActivated: Boolean = false,
		recoveryStart: String = start,
	): ReaderNavigationDecision = UploadRecoveryNavigation.decide(
		start = recoveryStart,
		url = url,
		isMainFrame = isMainFrame,
		isLinkActivated = isLinkActivated,
		currentUrl = recoveryStart,
	)

	@Test
	fun `the app's own deep links keep their meaning`() {
		assertEquals(ReaderNavigationDecision.Close, decide("readplace://reader/close"))
		assertEquals(ReaderNavigationDecision.Logout, decide("readplace://account/logout"))
	}

	@Test
	fun `each step of the upload stays in the sheet, tapped or not`() {
		val steps = listOf(
			"https://readplace.com/upload" to false,
			"https://readplace.com/upload?refused=too-large" to false,
			"https://readplace.com/upload/abc123" to true,
			"https://readplace.com/upload/abc123/received" to true,
			"https://READPLACE.com:443/upload/abc123" to false,
		)
		assertEquals(
			steps.map { ReaderNavigationDecision.Allow },
			steps.map { (url, tapped) -> decide(url, isLinkActivated = tapped) },
		)
	}

	@Test
	fun `leaving the upload path on our own origin closes the sheet, tapped or not`() {
		assertEquals(ReaderNavigationDecision.Close, decide("https://readplace.com/queue"))
		assertEquals(ReaderNavigationDecision.Close, decide("https://readplace.com/queue", isLinkActivated = true))
		assertEquals(ReaderNavigationDecision.Close, decide("https://readplace.com/signup"))
	}

	@Test
	fun `a path that only starts with the same letters is not under the upload`() {
		assertEquals(ReaderNavigationDecision.Close, decide("https://readplace.com/uploads"))
	}

	@Test
	fun `another scheme or port is another origin`() {
		assertEquals(ReaderNavigationDecision.Allow, decide("http://readplace.com/queue"))
		assertEquals(ReaderNavigationDecision.Allow, decide("https://readplace.com:8443/queue"))
	}

	@Test
	fun `another origin opens in the browser when tapped and loads when not`() {
		assertEquals(
			ReaderNavigationDecision.OpenExternally("https://example.org/help"),
			decide("https://example.org/help", isLinkActivated = true),
		)
		assertEquals(ReaderNavigationDecision.Allow, decide("https://storage.example.net/bucket"))
	}

	@Test
	fun `a subframe, an unparseable target and a hostless target follow the reader's own rule`() {
		assertEquals(ReaderNavigationDecision.Allow, decide("https://readplace.com/queue", isMainFrame = false))
		assertEquals(ReaderNavigationDecision.Allow, decide("https://readplace.com/a b"))
		assertEquals(
			ReaderNavigationDecision.OpenExternally("mailto:help@example.org"),
			decide("mailto:help@example.org", isLinkActivated = true),
		)
	}

	@Test
	fun `a start that cannot be parsed falls back to the reader's own rule`() {
		assertEquals(ReaderNavigationDecision.Allow, decide("https://readplace.com/queue", recoveryStart = "https://readplace.com/a b"))
	}

	@Test
	fun `a start ending in a slash still holds its own path`() {
		assertEquals(
			ReaderNavigationDecision.Allow,
			decide("https://readplace.com/upload/abc", recoveryStart = "https://readplace.com/upload/"),
		)
	}

	@Test
	fun `a local server without a port name compares by its own port`() {
		assertEquals(
			ReaderNavigationDecision.Close,
			decide("http://10.0.2.2:3000/queue", recoveryStart = "http://10.0.2.2:3000/upload"),
		)
		assertEquals(
			ReaderNavigationDecision.Allow,
			decide("custom://host/upload", recoveryStart = "custom://host/upload"),
		)
	}
}

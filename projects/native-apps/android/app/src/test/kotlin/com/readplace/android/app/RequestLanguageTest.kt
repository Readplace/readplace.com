package com.readplace.android.app

import com.readplace.android.R
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class RequestLanguageTest {
	private fun requestLanguage(): String = RuntimeEnvironment.getApplication().getString(R.string.request_language)

	@Test
	@Config(qualifiers = "en-rUS")
	fun `a device in US English asks the server for en-US`() {
		assertEquals("en-US", requestLanguage())
	}

	@Test
	@Config(qualifiers = "en-rAU")
	fun `a device in Australian English asks the server for en-AU`() {
		assertEquals("en-AU", requestLanguage())
	}
}

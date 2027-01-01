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
	private val resources = RuntimeEnvironment.getApplication().resources

	@Test
	@Config(qualifiers = "en-rUS")
	fun `an American device asks the server for American English`() {
		assertEquals("en-US", resources.getString(R.string.request_language))
	}

	@Test
	@Config(qualifiers = "en-rAU")
	fun `an Australian device asks the server for Australian English`() {
		assertEquals("en-AU", resources.getString(R.string.request_language))
	}
}

package com.readplace.android.app

import com.readplace.android.R
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "en-rAU")
class EnAuStringsTest {
	private val resources = RuntimeEnvironment.getApplication().resources

	@Test
	fun `an Australian device spells the denied sign-in error the Australian way`() {
		assertEquals("Authorisation was denied (access_denied).", resources.getString(R.string.error_auth_denied, "access_denied"))
	}

	@Test
	fun `an Australian device spells the missing code error the Australian way`() {
		assertEquals("No authorisation code was returned.", resources.getString(R.string.error_auth_missing_code))
	}

	@Test
	fun `an Australian device reads a string with no override from the default catalog`() {
		assertEquals("Security check failed (state mismatch).", resources.getString(R.string.error_auth_state_mismatch))
	}
}

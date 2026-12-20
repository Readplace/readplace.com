package com.readplace.android.media

import android.net.ConnectivityManager
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetwork
import kotlin.time.Duration.Companion.minutes

@RunWith(RobolectricTestRunner::class)
class NetworkWaitTest {
	private val application = RuntimeEnvironment.getApplication()
	private val connectivity = shadowOf(application.getSystemService(ConnectivityManager::class.java))

	@Test
	fun `a connection that comes inside the limit ends the wait`() = runTest {
		val waiting = async { NetworkWait(application, limit = 10.minutes).await() }
		runCurrent()

		connectivity.networkCallbacks.single().onAvailable(ShadowNetwork.newInstance(1))
		connectivity.networkCallbacks.toList().forEach { it.onAvailable(ShadowNetwork.newInstance(1)) }

		assertTrue(waiting.await())
		assertTrue(connectivity.networkCallbacks.isEmpty())
	}

	@Test
	fun `no connection within the limit ends the wait empty`() = runTest {
		val waiting = async { NetworkWait(application, limit = 10.minutes).await() }
		runCurrent()

		advanceTimeBy(10.minutes.inWholeMilliseconds + 1)

		assertFalse(waiting.await())
		assertTrue(connectivity.networkCallbacks.isEmpty())
	}
}

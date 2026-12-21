package com.readplace.android.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import com.readplace.android.R
import com.readplace.android.testing.ComposeHostActivityRule
import java.time.Instant
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LoginScreenLayoutTest {
	@get:Rule(order = 0)
	val host = ComposeHostActivityRule()

	@get:Rule(order = 1)
	val compose = createComposeRule()

	private class EphemeralFlags : KeyValueFlags {
		val values = mutableMapOf<String, Boolean>()

		override fun getBoolean(key: String): Boolean? = values[key]

		override fun putBoolean(key: String, value: Boolean) {
			values[key] = value
		}
	}

	private object SilentMusic : IntroMusic {
		override fun start() = Unit

		override fun stop() = Unit

		override fun restart() = Unit

		override fun seek(seconds: Double) = Unit

		override fun setMuted(muted: Boolean) = Unit

		override fun release() = Unit
	}

	private fun show() {
		val flags = EphemeralFlags()
		LaunchIntroSeen(flags).claim()
		val intro = LaunchIntroModel(
			seen = LaunchIntroSeen(flags),
			music = SilentMusic,
			mutePreference = IntroMutePreference(EphemeralFlags()),
			reduceMotion = true,
			isLoggedIn = false,
		)
		val rotation = SloganRotation(seed = 42uL, intervalMillis = 1L, startedAt = Instant.EPOCH, fallback = "Fallback.")
		compose.setContent {
			LoginScreen(
				rotation = rotation,
				loadSlogans = { emptyList() },
				errorText = null,
				reduceMotion = true,
				isForeground = true,
				intro = intro,
				onLogin = {},
				onSignup = {},
				onOpenPrivacyPolicy = {},
				busy = false,
			)
		}
	}

	private fun string(id: Int): String = ApplicationProvider.getApplicationContext<android.content.Context>().getString(id)

	@Test
	@Config(qualifiers = "w961dp-h552dp-land-tvdpi")
	fun `the footer can be reached in a short landscape window`() {
		show()

		compose.onNodeWithText(string(R.string.login_privacy_policy)).performScrollTo().assertIsDisplayed()
		compose.onNodeWithText(string(R.string.login_replay_intro)).assertIsDisplayed()
	}

	@Test
	@Config(qualifiers = "w600dp-h961dp-port-tvdpi")
	fun `the footer shows without scrolling on a portrait tablet`() {
		show()

		compose.onNodeWithText(string(R.string.login_privacy_policy)).assertIsDisplayed()
	}
}

package com.readplace.android.core

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.IOException

class ErrorMessagesTest {
	private fun text(error: Throwable): String? = messageOf(error, EnUsTranslations)

	private fun message(body: String): ServerMessage =
		ServerMessage(type = "warning", content = ServerMessage.Content(type = "text/html", body = body))

	@Test
	fun `api errors read their sentences from the catalog`() {
		assertEquals("Not signed in. Open Readplace and sign in first.", text(ApiError.NoToken()))
		assertEquals("Your session expired. Please sign in again.", text(ApiError.Unauthorized()))
		assertEquals(
			"The server replied in a format this app doesn't understand.",
			text(ApiError.UnsupportedMediaType("text/html")),
		)
		assertEquals("Could not read the server response.", text(ApiError.Decoding()))
	}

	@Test
	fun `a server error names its status, and its code when it has one`() {
		assertEquals("Server error 502.", text(ApiError.Server(502, code = null, serverMessage = null)))
		assertEquals("Server error 500 (boom).", text(ApiError.Server(500, code = "boom", serverMessage = null)))
	}

	@Test
	fun `a server error that carries the server's own message shows it`() {
		assertEquals("Slow down", text(ApiError.Server(429, code = "daily_save_limit", serverMessage = "Slow down")))
	}

	@Test
	fun `a refusal shows the server's messages, or the fallback when there are none`() {
		assertEquals("one\ntwo", text(ApiError.Refused(listOf(message("one"), message("two")))))
		assertEquals("Couldn't complete that.", text(ApiError.Refused(emptyList())))
	}

	@Test
	fun `oauth errors read their sentences from the catalog`() {
		assertEquals("Token exchange failed (HTTP 400).", text(OAuthError.TokenExchangeFailed(400)))
		assertEquals("Could not refresh the session. Please try again.", text(OAuthError.RefreshFailed()))
		assertEquals("The server returned an unexpected token response.", text(OAuthError.MalformedResponse()))
		assertEquals("No refresh token is stored. Please sign in again.", text(OAuthError.NoRefreshToken()))
		assertEquals("The session changed. Please try again.", text(OAuthError.SessionChanged()))
	}

	@Test
	fun `auth flow errors read their sentences from the catalog`() {
		assertEquals("Authorization was denied (access_denied).", text(AuthFlowError.Denied("access_denied")))
		assertEquals("No authorization code was returned.", text(AuthFlowError.MissingCode()))
		assertEquals("Security check failed (state mismatch).", text(AuthFlowError.StateMismatch()))
		assertEquals("The presenter's words", text(AuthFlowError.PresentationFailed("The presenter's words")))
	}

	@Test
	fun `any other error shows its own message`() {
		assertEquals("x", text(IOException("x")))
	}
}

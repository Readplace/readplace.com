package com.readplace.android.core

fun messageOf(error: Throwable, translations: Translations): String? =
	when (error) {
		is ApiError -> apiErrorText(error, translations)
		is OAuthError -> oauthErrorText(error, translations)
		is AuthFlowError -> authFlowErrorText(error, translations)
		else -> error.message
	}

private fun apiErrorText(error: ApiError, translations: Translations): String =
	when (error) {
		is ApiError.NoToken -> translations.text(TranslationKey.ERROR_API_NO_TOKEN)
		is ApiError.Unauthorized -> translations.text(TranslationKey.ERROR_API_UNAUTHORIZED)
		is ApiError.Server -> serverErrorText(error, translations)
		is ApiError.Refused -> error.messages.joinToString("\n") { it.plainText }
			.ifEmpty { translations.text(TranslationKey.ERROR_API_REFUSED_FALLBACK) }
		is ApiError.UnsupportedMediaType -> translations.text(TranslationKey.ERROR_API_UNSUPPORTED_MEDIA_TYPE)
		is ApiError.Decoding -> translations.text(TranslationKey.ERROR_API_DECODING)
	}

private fun serverErrorText(error: ApiError.Server, translations: Translations): String {
	val status = error.status.toString()
	return error.serverMessage
		?: error.code?.let { translations.text(TranslationKey.ERROR_API_SERVER_WITH_CODE, status, it) }
		?: translations.text(TranslationKey.ERROR_API_SERVER, status)
}

private fun oauthErrorText(error: OAuthError, translations: Translations): String =
	when (error) {
		is OAuthError.TokenExchangeFailed ->
			translations.text(TranslationKey.ERROR_OAUTH_TOKEN_EXCHANGE_FAILED, error.status.toString())
		is OAuthError.RefreshFailed -> translations.text(TranslationKey.ERROR_OAUTH_REFRESH_FAILED)
		is OAuthError.MalformedResponse -> translations.text(TranslationKey.ERROR_OAUTH_MALFORMED_RESPONSE)
		is OAuthError.NoRefreshToken -> translations.text(TranslationKey.ERROR_OAUTH_NO_REFRESH_TOKEN)
		is OAuthError.SessionChanged -> translations.text(TranslationKey.ERROR_OAUTH_SESSION_CHANGED)
	}

private fun authFlowErrorText(error: AuthFlowError, translations: Translations): String? =
	when (error) {
		is AuthFlowError.Denied -> translations.text(TranslationKey.ERROR_AUTH_DENIED, error.reason)
		is AuthFlowError.MissingCode -> translations.text(TranslationKey.ERROR_AUTH_MISSING_CODE)
		is AuthFlowError.StateMismatch -> translations.text(TranslationKey.ERROR_AUTH_STATE_MISMATCH)
		is AuthFlowError.PresentationFailed -> error.message
	}

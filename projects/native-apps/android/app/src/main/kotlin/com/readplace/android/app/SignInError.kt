package com.readplace.android.app

import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.messageOf

fun signInErrorText(outcome: Result<Unit>?, translations: Translations): String? =
	outcome?.exceptionOrNull()?.let { failure ->
		messageOf(failure, translations) ?: translations.text(TranslationKey.ERROR_SIGN_IN_FALLBACK)
	}

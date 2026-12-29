package com.readplace.android.app

import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import com.readplace.android.core.listen.ListenSession
import com.readplace.android.core.listen.ListenState
import java.util.Locale

enum class ListenMiddle { PAUSE, PLAY, AGAIN }

sealed interface ListenBarLine {
	data class Controls(
		val words: String,
		val pageLabel: String?,
		val middle: ListenMiddle,
		val canSkip: Boolean,
		val isAnnounced: Boolean,
	) : ListenBarLine

	data class Failure(val words: String) : ListenBarLine

	companion object {
		fun of(session: ListenSession, translations: Translations, wordsLocale: Locale): ListenBarLine {
			fun controls(words: TranslationKey, middle: ListenMiddle) =
				Controls(
					words = translations.text(words),
					pageLabel = session.article.pageLabel,
					middle = middle,
					canSkip = middle != ListenMiddle.AGAIN,
					isAnnounced = middle == ListenMiddle.AGAIN,
				)
			return when (val state = session.state) {
				ListenState.Preparing -> controls(TranslationKey.LISTEN_PREPARING, ListenMiddle.PAUSE)
				ListenState.Speaking -> controls(TranslationKey.LISTEN_SPEAKING, ListenMiddle.PAUSE)
				is ListenState.Paused -> controls(TranslationKey.LISTEN_PAUSED, ListenMiddle.PLAY)
				ListenState.Finished -> controls(TranslationKey.LISTEN_FINISHED, ListenMiddle.AGAIN)
				is ListenState.NoVoice -> {
					val language = Locale.forLanguageTag(state.languageTag).getDisplayLanguage(wordsLocale)
					Failure(translations.text(TranslationKey.LISTEN_NO_VOICE, language))
				}
				ListenState.Stopped -> Failure(translations.text(TranslationKey.LISTEN_STOPPED))
			}
		}
	}
}

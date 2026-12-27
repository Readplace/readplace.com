package com.readplace.android.core.listen

import java.util.Locale

data class LanguageGuess(val tag: String, val confidence: Float)

data class DeviceVoice(
	val name: String,
	val locale: Locale,
	val quality: Int,
	val needsNetwork: Boolean,
	val isInstalled: Boolean,
)

data class ListenDevice(
	val detectLanguage: (String) -> LanguageGuess?,
	val voices: () -> List<DeviceVoice>,
	val defaultVoiceName: () -> String?,
	val phoneLocale: () -> Locale,
)

sealed interface ListenVoiceChoice {
	data class Found(val voice: DeviceVoice) : ListenVoiceChoice

	data class Missing(val languageTag: String) : ListenVoiceChoice
}

private const val DETECTED_CHARACTERS = 2_000
private const val LEAST_CONFIDENCE = 0.5f

fun chooseListenVoice(blocks: List<String>, device: ListenDevice): ListenVoiceChoice {
	val phoneLocale = device.phoneLocale()
	val languageTag = detectedLanguageTag(blocks, device) ?: phoneLocale.toLanguageTag()
	val language = Locale.forLanguageTag(languageTag).isO3Language
	val candidates = device.voices().filter { it.isInstalled && !it.needsNetwork && it.locale.isO3Language == language }
	val defaultVoiceName = device.defaultVoiceName()
	val voice = candidates.firstOrNull { it.name == defaultVoiceName } ?: candidates.minWithOrNull(bestFirst(phoneLocale))
	return if (voice == null) ListenVoiceChoice.Missing(languageTag) else ListenVoiceChoice.Found(voice)
}

private fun detectedLanguageTag(blocks: List<String>, device: ListenDevice): String? {
	val text = blocks.drop(1).joinToString("\n").take(DETECTED_CHARACTERS)
	if (text.isEmpty()) return null
	return device.detectLanguage(text)?.takeIf { it.confidence >= LEAST_CONFIDENCE }?.tag
}

private fun bestFirst(phoneLocale: Locale): Comparator<DeviceVoice> {
	val phoneCountries = setOf(phoneLocale.country, phoneLocale.isO3Country)
	return compareBy({ -it.quality }, { it.locale.country !in phoneCountries }, { it.name })
}

package com.readplace.android.core.listen

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class ListenVoiceChoiceTest {
	private val blocks = listOf("Title", "First paragraph.", "Second paragraph.")
	private val german = voice("de-one", Locale.GERMANY)
	private val american = voice("en-one", Locale.US)

	private fun voice(
		name: String,
		locale: Locale,
		quality: Int = 300,
		needsNetwork: Boolean = false,
		isInstalled: Boolean = true,
	) = DeviceVoice(name = name, locale = locale, quality = quality, needsNetwork = needsNetwork, isInstalled = isInstalled)

	private fun device(
		vararg voices: DeviceVoice,
		guess: LanguageGuess? = LanguageGuess(tag = "en", confidence = 0.9f),
		defaultVoiceName: String? = null,
		phoneLocale: Locale = Locale.US,
	) = ListenDevice(
		detectLanguage = { guess },
		voices = { voices.toList() },
		defaultVoiceName = { defaultVoiceName },
		phoneLocale = { phoneLocale },
	)

	@Test
	fun `a German article gets a German voice`() {
		assertEquals(
			ListenVoiceChoice.Found(german),
			chooseListenVoice(blocks, device(american, german, guess = LanguageGuess(tag = "de", confidence = 0.9f))),
		)
	}

	@Test
	fun `a voice named eng GBR reads an English article`() {
		val samsung = voice("en-samsung", Locale("eng", "GBR"))

		assertEquals(ListenVoiceChoice.Found(samsung), chooseListenVoice(blocks, device(german, samsung)))
	}

	@Test
	fun `under half confidence takes the phone's language`() {
		assertEquals(
			ListenVoiceChoice.Found(american),
			chooseListenVoice(blocks, device(german, american, guess = LanguageGuess(tag = "de", confidence = 0.49f))),
		)
	}

	@Test
	fun `half confidence takes the detected language`() {
		assertEquals(
			ListenVoiceChoice.Found(german),
			chooseListenVoice(blocks, device(german, american, guess = LanguageGuess(tag = "de", confidence = 0.5f))),
		)
	}

	@Test
	fun `no guess takes the phone's language`() {
		assertEquals(ListenVoiceChoice.Found(american), chooseListenVoice(blocks, device(german, american, guess = null)))
	}

	@Test
	fun `no text after the title takes the phone's language without detecting`() {
		val detected = mutableListOf<String>()
		val device = device(german, american).copy(
			detectLanguage = {
				detected += it
				LanguageGuess(tag = "de", confidence = 0.9f)
			},
		)

		assertEquals(ListenVoiceChoice.Found(american), chooseListenVoice(listOf("Titel"), device))
		assertEquals(emptyList<String>(), detected)
	}

	@Test
	fun `the language is detected on the first 2000 characters after the title`() {
		val detected = mutableListOf<String>()
		val device = device(american).copy(
			detectLanguage = {
				detected += it
				LanguageGuess(tag = "en", confidence = 0.9f)
			},
		)

		chooseListenVoice(listOf("Title", "a".repeat(1_500), "b".repeat(1_500)), device)

		assertEquals(listOf("a".repeat(1_500) + "\n" + "b".repeat(499)), detected)
	}

	@Test
	fun `a network voice is never chosen`() {
		val network = voice("en-network", Locale.US, quality = 500, needsNetwork = true)

		assertEquals(ListenVoiceChoice.Found(american), chooseListenVoice(blocks, device(network, american, defaultVoiceName = "en-network")))
	}

	@Test
	fun `an uninstalled voice is never chosen`() {
		val uninstalled = voice("en-uninstalled", Locale.US, quality = 500, isInstalled = false)

		assertEquals(ListenVoiceChoice.Found(american), chooseListenVoice(blocks, device(uninstalled, american, defaultVoiceName = "en-uninstalled")))
	}

	@Test
	fun `no voice for the language is Missing`() {
		assertEquals(
			ListenVoiceChoice.Missing(languageTag = "is"),
			chooseListenVoice(blocks, device(german, american, guess = LanguageGuess(tag = "is", confidence = 0.9f), defaultVoiceName = "en-one")),
		)
	}

	@Test
	fun `no voice for the phone's language is Missing with the phone's tag`() {
		assertEquals(
			ListenVoiceChoice.Missing(languageTag = "en-AU"),
			chooseListenVoice(blocks, device(german, guess = null, phoneLocale = Locale("en", "AU"))),
		)
	}

	@Test
	fun `the default voice wins over a better one`() {
		val better = voice("en-better", Locale.US, quality = 500)

		assertEquals(ListenVoiceChoice.Found(american), chooseListenVoice(blocks, device(better, american, defaultVoiceName = "en-one")))
	}

	@Test
	fun `the highest quality wins over the phone's country`() {
		val better = voice("en-better", Locale.UK, quality = 500)

		assertEquals(ListenVoiceChoice.Found(better), chooseListenVoice(blocks, device(american, better)))
	}

	@Test
	fun `the phone's country wins over the name in both spellings`() {
		val british = voice("en-two", Locale.UK)
		val samsungBritish = voice("en-two", Locale("eng", "GBR"))

		assertEquals(
			listOf(british, samsungBritish).map(ListenVoiceChoice::Found),
			listOf(british, samsungBritish).map { chooseListenVoice(blocks, device(american, it, phoneLocale = Locale.UK)) },
		)
	}

	@Test
	fun `the name settles voices that are otherwise equal`() {
		val later = voice("en-two", Locale.US)

		assertEquals(ListenVoiceChoice.Found(american), chooseListenVoice(blocks, device(later, american)))
	}
}

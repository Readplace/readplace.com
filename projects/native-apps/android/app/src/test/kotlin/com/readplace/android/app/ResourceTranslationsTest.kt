package com.readplace.android.app

import com.readplace.android.core.EnUsTranslations
import com.readplace.android.core.TranslationKey
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class ResourceTranslationsTest {
	@Test
	fun `every key reads the same text from the resources as from strings xml`() {
		val translations = ResourceTranslations(RuntimeEnvironment.getApplication().resources)
		for (key in TranslationKey.entries) {
			assertEquals(key.name, EnUsTranslations.text(key, "A", "B"), translations.text(key, "A", "B"))
		}
	}
}

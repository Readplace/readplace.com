package com.readplace.android.core

import java.io.File
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

object EnUsTranslations : Translations {
	private val values: Map<String, String> by lazy {
		val document = DocumentBuilderFactory.newInstance()
			.newDocumentBuilder()
			.parse(File("src/main/res/values/strings.xml"))
		val strings = document.getElementsByTagName("string")
		(0 until strings.length)
			.map { strings.item(it) }
			.filterIsInstance<Element>()
			.associate { it.getAttribute("name") to it.textContent.replace("\\'", "'").replace("\\\"", "\"") }
	}

	override fun text(key: TranslationKey, vararg args: String): String {
		val value = checkNotNull(values[key.name.lowercase()]) { "strings.xml has no ${key.name.lowercase()}" }
		return String.format(Locale.ROOT, value, *args)
	}
}

package com.readplace.android.core

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

object ReadlistQuery {
	private const val TEXT_FIELD = "q"

	fun textField(action: SirenAction): SirenField? = action.fields.orEmpty().firstOrNull { it.isText }

	fun choiceFields(action: SirenAction): List<SirenField> =
		action.fields.orEmpty().filter { it.type == "checkbox" && it.options.isNotEmpty() }

	fun appliedChoices(action: SirenAction): Map<String, Set<String>> =
		choiceFields(action).associate { field -> field.name to field.options.filter { it.selected }.map { it.value }.toSet() }

	fun href(action: SirenAction, text: String, choices: Map<String, Set<String>>, baseUrl: String): String? {
		val address = action.href?.let { Href.resolve(it, baseUrl) }?.toHttpUrlOrNull() ?: return null
		val query = address.newBuilder()
		for (field in action.fields.orEmpty()) {
			for (value in values(field = field, text = text, choices = choices)) query.addQueryParameter(field.name, value)
		}
		return query.build().toString()
	}

	private fun values(field: SirenField, text: String, choices: Map<String, Set<String>>): List<String> =
		when {
			field.type == "hidden" -> listOfNotNull(field.value)
			field.isText -> listOf(text.trim()).filter { it.isNotEmpty() }
			field.type == "checkbox" -> field.options.map { it.value }.filter { it in choices[field.name].orEmpty() }
			else -> emptyList()
		}

	private val SirenField.isText: Boolean get() = type == "search" && name == TEXT_FIELD
}

package com.readplace.android.core

import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

@Serializable
data class SavedPlace(val articleId: String, val offset: Int)

@Serializable
data class SavedList(
	val href: String,
	val pagesHeld: Int,
	val place: SavedPlace?,
	val openArticleId: String?,
	val unsentText: String?,
	val filterDraft: Map<String, Set<String>>?,
	val unappliedChoices: Map<String, Set<String>>?,
)

class SavedListRecorder(val restored: SavedList?, private val keep: (SavedList?) -> Unit) {
	fun record(list: SavedList?): Unit = keep(list)
}

class SavedListHolder(encoded: String?) {
	private var held: SavedList? = encoded?.let(::decoded)
	private var clears = 0

	fun encoded(): String? = held?.let { Json.encodeToString(SavedList.serializer(), it) }

	fun clear() {
		held = null
		clears += 1
	}

	fun recorder(): SavedListRecorder {
		val startedAt = clears
		return SavedListRecorder(restored = held, keep = { list -> if (startedAt == clears) held = list })
	}

	suspend fun clearWhenSignedOut(isLoggedIn: Flow<Boolean>) {
		isLoggedIn.collect { loggedIn -> if (!loggedIn) clear() }
	}

	private fun decoded(encoded: String): SavedList? =
		try {
			Json.decodeFromString(SavedList.serializer(), encoded)
		} catch (_: SerializationException) {
			null
		}
}

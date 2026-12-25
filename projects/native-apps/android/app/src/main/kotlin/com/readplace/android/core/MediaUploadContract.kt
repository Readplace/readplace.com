package com.readplace.android.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull

data class UploadKind(
	val name: String,
	val description: String,
	val extensions: List<String>,
	val ceilingBytes: Long,
	val ceilingLabel: String,
)

data class UploadEntry(
	val kinds: List<UploadKind>,
	val transcriptAllowance: String?,
	val transcriptAllowanceSeconds: Long?,
	val stage: SirenAction,
)

data class StagedUpload(
	val selfHref: String,
	val itemHref: String?,
	val content: SirenAction?,
	val confirm: SirenAction,
)

sealed interface UploadState {
	data class Staged(val upload: StagedUpload) : UploadState
	data object Accepted : UploadState
	data class Failed(val refusal: UploadRefused) : UploadState
	data object Gone : UploadState
}

class UploadRefused(
	val status: Int,
	val code: String?,
	val messages: List<ServerMessage>,
	val retryAt: String?,
) : Exception(messages.joinToString("\n") { it.plainText }.ifEmpty { "Upload refused ($status${code?.let { ", $it" } ?: ""})." }) {
	val plainMessage: String? get() = messages.joinToString("\n") { it.plainText }.ifEmpty { null }
}

object MediaUploadDecoding {
	const val STAGE_ACTION = "stage-upload"
	const val CONTENT_ACTION = "upload-content"
	const val CONFIRM_ACTION = "confirm-received"
	private const val ITEM_REL = "uploaded-item"
	private const val ITEM_CLASS = "uploaded-item"
	private const val RELATED_REL = "related"

	fun entry(element: JsonElement): UploadEntry? {
		val obj = element as? JsonObject ?: return null
		val stage = actions(obj).firstOrNull { it.name == STAGE_ACTION } ?: return null
		val properties = obj["properties"] as? JsonObject
		val kinds = (properties?.get("kinds") as? JsonArray).orEmpty().mapNotNull(::kind)
		return UploadEntry(
			kinds = kinds,
			transcriptAllowance = string(properties?.get("transcriptAllowance")),
			transcriptAllowanceSeconds = (properties?.get("transcriptAllowanceSeconds") as? JsonPrimitive)?.longOrNull,
			stage = stage,
		)
	}

	fun staged(element: JsonElement): StagedUpload? {
		val obj = element as? JsonObject ?: return null
		val links = links(obj)
		val selfHref = links.firstOrNull { it.rel.contains("self") }?.href ?: return null
		val actions = actions(obj)
		val confirm = actions.firstOrNull { it.name == CONFIRM_ACTION && it.href != null } ?: return null
		val content = actions.firstOrNull { it.name == CONTENT_ACTION && isStorageForm(it) }
		return StagedUpload(
			selfHref = selfHref,
			itemHref = links.firstOrNull { ITEM_REL in it.rel }?.href,
			content = content,
			confirm = confirm,
		)
	}

	fun uploadedItem(element: JsonElement): SirenLink? {
		val obj = element as? JsonObject ?: return null
		if ((obj["class"] as? JsonArray).orEmpty().none { string(it) == ITEM_CLASS }) return null
		return links(obj).firstOrNull { RELATED_REL in it.rel && it.href != null && !it.title.isNullOrBlank() }
	}

	private fun isStorageForm(action: SirenAction): Boolean =
		action.href != null &&
			action.method.equals("POST", ignoreCase = true) &&
			MediaType.matches(action.type, "multipart/form-data") &&
			action.fields.orEmpty().count { it.type == "file" } == 1

	private fun kind(element: JsonElement): UploadKind? {
		val obj = element as? JsonObject ?: return null
		val accepts = obj["accepts"] as? JsonObject ?: return null
		val ceiling = (obj["uploadCeilingBytes"] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull ?: return null
		return UploadKind(
			name = string(obj["name"]) ?: return null,
			description = string(obj["description"]) ?: return null,
			extensions = accepts.values.flatMap { (it as? JsonArray).orEmpty().mapNotNull(::string) },
			ceilingBytes = ceiling.toLong(),
			ceilingLabel = string(obj["ceilingLabel"]) ?: return null,
		)
	}

	private fun links(obj: JsonObject): List<SirenLink> =
		(obj["links"] as? JsonArray).orEmpty().mapNotNull { runCatching { SirenDecoding.link(it) }.getOrNull() }

	private fun actions(obj: JsonObject): List<SirenAction> =
		(obj["actions"] as? JsonArray).orEmpty().mapNotNull { runCatching { SirenDecoding.action(it) }.getOrNull() }

	private fun string(element: JsonElement?): String? =
		(element as? JsonPrimitive)?.takeIf { it.isString }?.content
}

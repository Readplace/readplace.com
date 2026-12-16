package com.readplace.android.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull

/** One kind of file the server takes, as its upload entry describes it. */
data class UploadKind(
	val name: String,
	val description: String,
	val extensions: List<String>,
	val ceilingBytes: Long,
	val ceilingLabel: String,
)

/** The server's upload entry: what it takes, the transcript allowance, and how to stage. */
data class UploadEntry(
	val kinds: List<UploadKind>,
	val transcriptAllowance: String?,
	val transcriptAllowanceSeconds: Long?,
	val stage: SirenAction,
)

/** A staged upload. [content] is the signed storage form, absent when the server
 * already holds the bytes and only a confirm remains. */
data class StagedUpload(
	val selfHref: String,
	val content: SirenAction?,
	val confirm: SirenAction,
)

/** What the staged upload's own link says about it now. */
sealed interface UploadState {
	data class Staged(val upload: StagedUpload) : UploadState
	data object Accepted : UploadState
	data class Failed(val refusal: UploadRefused) : UploadState
	data object Gone : UploadState
}

/** The server or storage answered an upload request with something other than
 * success. Keeps the status and code, which decide what the client does next. */
class UploadRefused(
	val status: Int,
	val code: String?,
	val messages: List<ServerMessage>,
	val retryAt: String?,
) : Exception(messages.joinToString("\n") { it.plainText }.ifEmpty { "Upload refused ($status${code?.let { ", $it" } ?: ""})." }) {
	/** The server's own words, or null when it sent none. */
	val plainMessage: String? get() = messages.joinToString("\n") { it.plainText }.ifEmpty { null }
}

object MediaUploadDecoding {
	const val STAGE_ACTION = "stage-upload"
	const val CONTENT_ACTION = "upload-content"
	const val CONFIRM_ACTION = "confirm-received"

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
		val selfHref = (obj["links"] as? JsonArray).orEmpty()
			.mapNotNull { runCatching { SirenDecoding.link(it) }.getOrNull() }
			.firstOrNull { it.rel.contains("self") }?.href ?: return null
		val actions = actions(obj)
		val confirm = actions.firstOrNull { it.name == CONFIRM_ACTION && it.href != null } ?: return null
		val content = actions.firstOrNull { it.name == CONTENT_ACTION && isStorageForm(it) }
		return StagedUpload(selfHref = selfHref, content = content, confirm = confirm)
	}

	/** The capture flow has a raw `PUT` action of the same name; only a multipart
	 * `POST` with a file field is a storage form. */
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

	private fun actions(obj: JsonObject): List<SirenAction> =
		(obj["actions"] as? JsonArray).orEmpty().mapNotNull { runCatching { SirenDecoding.action(it) }.getOrNull() }

	private fun string(element: JsonElement?): String? =
		(element as? JsonPrimitive)?.takeIf { it.isString }?.content
}

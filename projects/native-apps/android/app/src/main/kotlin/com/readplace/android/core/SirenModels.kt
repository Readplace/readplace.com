package com.readplace.android.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.URI
import java.time.Instant
import java.time.format.DateTimeParseException

// region Wire format (Siren)

/**
 * A hypermedia link. `href` is nullable: a link advertised without one is kept but
 * unactionable — the client follows only the hrefs it is given — so a partial or
 * evolving link never fails the surrounding decode. `title` is the server's human
 * label, used verbatim as the control's label and accessibility text.
 */
data class SirenLink(
	val rel: List<String>,
	val href: String?,
	val title: String?,
	val classes: List<String>? = null,
)

/**
 * One field of an action. `value` is the server's pre-filled default when present;
 * the field `name` is part of the protocol vocabulary the client keys on (e.g.
 * `status`). The value is always carried as a string because the generic invoker
 * posts it form-/JSON-encoded, but the server may declare it as a JSON number
 * (e.g. a numeric `page`); such a value is coerced to its string form on decode so
 * it isn't dropped.
 */
data class SirenField(
	val name: String,
	val type: String?,
	val value: String?,
	val title: String? = null,
	val options: List<SirenFieldOption> = emptyList(),
)

data class SirenFieldOption(
	val value: String,
	val title: String,
	val selected: Boolean,
)

/**
 * A Siren action: the server declares its href, method, type and fields and the
 * client follows them rather than constructing a request. `href` is nullable so an
 * action advertised without one decodes and is simply treated as unactionable.
 * A method-less action defaults to `GET` (the Siren default) rather than failing
 * the decode.
 */
data class SirenAction(
	val name: String,
	val href: String?,
	val method: String,
	val title: String?,
	val type: String?,
	val fields: List<SirenField>?,
)

data class ReadTimeProperty(
	val value: String,
	val label: String,
)

sealed interface CrawlEstimate {
	data class Quiet(val revealInSeconds: Int, val seconds: Int) : CrawlEstimate
	data class Counting(val seconds: Int) : CrawlEstimate
	data object AlmostThere : CrawlEstimate
}

data class ArticleSender(
	val name: String,
	val address: String,
)

data class ArticleVia(
	val label: String,
	val sender: ArticleSender?,
)

enum class ContentState(val wire: String) {
	Available("available"),
	Processing("processing"),
	Unavailable("unavailable"),
	;

	companion object {
		fun of(wire: String?): ContentState? = entries.firstOrNull { it.wire == wire }
	}
}

data class ArticleProcessing(
	val label: String,
	val estimate: CrawlEstimate?,
	val refreshHref: String,
	val refreshAfterSeconds: Int,
)

/**
 * The properties of an article entity. Everything except `id`/`url` is optional so
 * a single malformed or evolving entity never fails the decode of the whole
 * collection.
 */
data class ArticleProperties(
	val id: String,
	val url: String,
	val title: String?,
	val siteName: String?,
	val excerpt: String?,
	val wordCount: Int?,
	val imageUrl: String?,
	val readTime: ReadTimeProperty?,
	val status: String?,
	val savedAt: String?,
	val readAt: String?,
	/** The server's explicit presentational read-state. Nullable so an older server
	 * that doesn't emit it still decodes; the client falls back to deriving read
	 * state from `status`/`readAt` only then. */
	val isRead: Boolean?,
	val messages: List<ServerMessage>?,
	val processing: ArticleProcessing?,
	val contentVersion: String?,
	val kindLabel: String? = null,
	val suggestion: String? = null,
	val via: ArticleVia? = null,
	val contentState: ContentState?,
)

data class SirenEntity(
	val classes: List<String>?,
	val rel: List<String>?,
	val properties: ArticleProperties?,
	val links: List<SirenLink>?,
	val actions: List<SirenAction>?,
)

/** A non-fatal reason the server attaches to a collection (e.g. a URL that
 * couldn't be saved). `code` is nullable: the client renders only `message`, so a
 * warning whose classifier the client doesn't read still surfaces its text. */
data class SirenWarning(
	val code: String?,
	val message: String,
)

/** A `{label, rel, href}` entry the server lists under a collection's `tabs` or
 * `readlists`. Both channels share this wire shape; the domain projects each into
 * [ReadlistTab] / [Readlist]. `rel == "current"` is how the server marks which one
 * the collection is showing — the client never infers it from position or label. */
data class CollectionReadlistEntry(
	val label: String,
	val rel: String,
	val href: String,
	val description: String? = null,
	val plainHref: String? = null,
	val preferences: ReadlistDestination? = null,
	val integrations: ReadlistDestination? = null,
	val createReadlist: ReadlistDestination? = null,
)

data class ReadlistSortEntry(
	val label: String,
	val rel: String,
	val order: String,
	val href: String,
)

data class ClearFind(val title: String, val href: String)

data class FindArticles(
	val clear: ClearFind?,
	val clearSearch: ClearFind?,
	val clearFilters: ClearFind?,
	val noMatchesTitle: String?,
)

data class ReadlistDestination(val label: String, val href: String)

data class CollectionProperties(
	val warning: SirenWarning?,
	val messages: List<ServerMessage>?,
	val appearance: String?,
	/** The status tabs and sibling readlists the server advertised, in wire order.
	 * Null when the server offered neither (an older server, or a collection with a
	 * single readlist and no tabs) — decoded leniently so one malformed entry drops
	 * without blanking the collection. */
	val tabs: List<CollectionReadlistEntry>?,
	val readlists: List<CollectionReadlistEntry>?,
	val browseReadlists: List<CollectionReadlistEntry>?,
	val hint: CollectionHint?,
	val totalLabel: String?,
	val sort: List<ReadlistSortEntry>?,
	val findArticles: FindArticles?,
)

data class CollectionHint(val text: String, val linkLabel: String, val linkHref: String)

data class SirenCollection(
	val classes: List<String>?,
	val properties: CollectionProperties?,
	val entities: List<SirenEntity>?,
	val links: List<SirenLink>?,
	val actions: List<SirenAction>?,
)

/** The properties block on a Siren error body. A `code` + `message` describes a
 * conventional error; `messages` carries server-authored content the client
 * renders generically. All nullable so either shape decodes. */
data class SirenErrorProperties(
	val code: String?,
	val message: String?,
	val messages: List<ServerMessage>?,
)

data class SirenErrorBody(
	val properties: SirenErrorProperties,
	val links: List<SirenLink>?,
)

/**
 * A server-authored message a client renders generically — it carries no
 * feature-specific code or action. `type` selects presentation (mapped to [kind]);
 * `content` is a small HTML fragment. A stable contract shared across the clients.
 */
data class ServerMessage(
	val type: String,
	val content: Content,
) {
	data class Content(val type: String, val body: String)

	/** How a client should present a message. The wire `type` stays a String so an
	 * unknown future value still decodes; this maps it for the UI and treats any
	 * unrecognized value as [Kind.WARNING] (the neutral default). */
	enum class Kind { WARNING, ERROR }

	val kind: Kind get() = if (type == "error") Kind.ERROR else Kind.WARNING

	/** Whether this client can render the message. `false` for a media type the
	 * client doesn't understand, in which case the message is dropped rather than
	 * surfaced as text. */
	val isRenderable: Boolean get() = content.type == RENDERABLE_MEDIA_TYPE

	/** The message body as plain text. `content` is a small server-authored HTML
	 * fragment; this app shows it as text — the visible text still names any address
	 * to email. */
	val plainText: String
		get() = decodeHtmlEntities(content.body.replace(TAG, "")).trim()

	companion object {
		/** The one content media type the clients know how to render. A message with
		 * any other `content.type` is ignored — never shown — so the server can adopt
		 * a richer media type without older clients mis-rendering an unknown body. */
		const val RENDERABLE_MEDIA_TYPE = "text/html"

		private val TAG = Regex("<[^>]+>")

		private val NAMED_REFERENCES = mapOf(
			"amp" to '&', "lt" to '<', "gt" to '>', "quot" to '"', "apos" to '\'',
		)

		/**
		 * Decodes HTML character references in a single left-to-right pass, so a
		 * correctly-escaped `&amp;lt;` resolves once to the text `&lt;` rather than
		 * twice to `<`. A chained replace would decode `&amp;` first and then
		 * re-interpret the `&lt;` it just produced. A bare `&`, an unterminated
		 * reference, or an unknown name is left verbatim.
		 */
		fun decodeHtmlEntities(input: String): String {
			if (!input.contains('&')) return input
			val output = StringBuilder(input.length)
			var cursor = 0
			while (cursor < input.length) {
				val character = input[cursor]
				val semicolon = if (character == '&') input.indexOf(';', cursor + 1) else -1
				val decoded =
					if (semicolon > cursor) decodeReference(input.substring(cursor + 1, semicolon)) else null
				if (decoded == null) {
					output.append(character)
					cursor++
				} else {
					output.append(decoded)
					cursor = semicolon + 1
				}
			}
			return output.toString()
		}

		/** Resolves the inside of a single `&…;` reference — a known name (`amp`) or a
		 * `#`-prefixed decimal/hex code point — or null when it is neither. */
		private fun decodeReference(body: String): String? {
			NAMED_REFERENCES[body]?.let { return it.toString() }
			if (!body.startsWith("#")) return null
			val digits = body.drop(1)
			val isHex = digits.startsWith("x") || digits.startsWith("X")
			val value = (if (isHex) digits.drop(1) else digits)
				.toIntOrNull(if (isHex) 16 else 10) ?: return null
			if (value < 0 || value > 0x10FFFF) return null
			return runCatching { String(Character.toChars(value)) }.getOrNull()
		}
	}
}

// endregion

// region Lenient decoding

/**
 * Maps a parsed JSON tree onto the models above.
 *
 * Every array is mapped element-by-element with the failures dropped, so one
 * malformed link, action or entity degrades to unactionable instead of blanking
 * the whole response — the contract requires a page to survive one bad control.
 * `ignoreUnknownKeys` alone cannot express that: it tolerates extra keys but still
 * fails the whole array on one malformed element.
 */
object SirenDecoding {
	fun collection(element: JsonElement): SirenCollection? {
		val obj = element as? JsonObject ?: return null
		return SirenCollection(
			classes = stringList(obj["class"]),
			properties = collectionProperties(obj["properties"]),
			entities = lossyList(obj["entities"], ::entity),
			links = lossyList(obj["links"], ::link),
			actions = lossyList(obj["actions"], ::action),
		)
	}

	fun entity(element: JsonElement): SirenEntity? {
		val obj = element as? JsonObject ?: return null
		return SirenEntity(
			classes = stringList(obj["class"]),
			rel = stringList(obj["rel"]),
			properties = articleProperties(obj["properties"]),
			links = lossyList(obj["links"], ::link),
			actions = lossyList(obj["actions"], ::action),
		)
	}

	fun errorBody(element: JsonElement): SirenErrorBody? {
		val obj = element as? JsonObject ?: return null
		val properties = obj["properties"] as? JsonObject ?: return null
		return SirenErrorBody(
			SirenErrorProperties(
				code = string(properties["code"]),
				message = string(properties["message"]),
				messages = lossyList(properties["messages"], ::serverMessage),
			),
			links = lossyList(obj["links"], ::link),
		)
	}

	fun link(element: JsonElement): SirenLink? {
		val obj = element as? JsonObject ?: return null
		val rel = stringList(obj["rel"]) ?: return null
		return SirenLink(rel = rel, href = string(obj["href"]), title = string(obj["title"]), classes = stringList(obj["class"]))
	}

	fun action(element: JsonElement): SirenAction? {
		val obj = element as? JsonObject ?: return null
		val name = string(obj["name"]) ?: return null
		return SirenAction(
			name = name,
			href = string(obj["href"]),
			method = string(obj["method"]) ?: "GET",
			title = string(obj["title"]),
			type = string(obj["type"]),
			fields = lossyList(obj["fields"], ::field),
		)
	}

	fun field(element: JsonElement): SirenField? {
		val obj = element as? JsonObject ?: return null
		val name = string(obj["name"]) ?: return null
		return SirenField(
			name = name,
			type = string(obj["type"]),
			value = fieldValue(obj["value"]),
			title = string(obj["title"]),
			options = lossyList(obj["options"], ::fieldOption).orEmpty(),
		)
	}

	private fun fieldOption(element: JsonElement): SirenFieldOption? {
		val obj = element as? JsonObject ?: return null
		val value = string(obj["value"]) ?: return null
		val title = string(obj["title"]) ?: return null
		return SirenFieldOption(value = value, title = title, selected = boolean(obj["selected"]) ?: false)
	}

	fun serverMessage(element: JsonElement): ServerMessage? {
		val obj = element as? JsonObject ?: return null
		val type = string(obj["type"]) ?: return null
		val content = obj["content"] as? JsonObject ?: return null
		val contentType = string(content["type"]) ?: return null
		val body = string(content["body"]) ?: return null
		return ServerMessage(type, ServerMessage.Content(contentType, body))
	}

	private fun collectionProperties(element: JsonElement?): CollectionProperties? {
		val obj = element as? JsonObject ?: return null
		return CollectionProperties(
			warning = warning(obj["warning"]),
			messages = lossyList(obj["messages"], ::serverMessage),
			appearance = string(obj["appearance"]),
			tabs = lossyList(obj["tabs"], ::readlistEntry),
			readlists = lossyList(obj["readlists"], ::readlistEntry),
			browseReadlists = lossyList(obj["browseReadlists"], ::readlistEntry),
			hint = obj["hint"]?.let(::collectionHint),
			totalLabel = (obj["total"] as? JsonObject)?.let { string(it["label"]) }?.takeIf { it.isNotBlank() },
			sort = lossyList(obj["sort"], ::sortEntry),
			findArticles = findArticles(obj["findArticles"]),
		)
	}

	private fun sortEntry(element: JsonElement): ReadlistSortEntry? {
		val obj = element as? JsonObject ?: return null
		val label = string(obj["label"]) ?: return null
		val rel = string(obj["rel"]) ?: return null
		val order = string(obj["order"]) ?: return null
		val href = string(obj["href"]) ?: return null
		return ReadlistSortEntry(label = label, rel = rel, order = order, href = href)
	}

	private fun findArticles(element: JsonElement?): FindArticles? {
		val obj = element as? JsonObject ?: return null
		return FindArticles(
			clear = clearFind(obj["clear"]),
			clearSearch = clearFind(obj["clearSearch"]),
			clearFilters = clearFind(obj["clearFilters"]),
			noMatchesTitle = (obj["noMatches"] as? JsonObject)?.let { string(it["title"]) },
		)
	}

	private fun clearFind(element: JsonElement?): ClearFind? {
		val obj = element as? JsonObject ?: return null
		val title = string(obj["title"]) ?: return null
		val href = string(obj["href"]) ?: return null
		return ClearFind(title = title, href = href)
	}

	fun collectionHint(element: JsonElement): CollectionHint? {
		val obj = element as? JsonObject ?: return null
		val text = string(obj["text"]) ?: return null
		val link = obj["link"] as? JsonObject ?: return null
		val label = string(link["label"]) ?: return null
		val href = string(link["href"]) ?: return null
		return CollectionHint(text = text, linkLabel = label, linkHref = href)
	}

	/** One `{label, rel, href}` entry from a collection's `tabs`/`readlists` array.
	 * All three are required, so an entry missing any is dropped by [lossyList] while
	 * valid siblings and the collection's articles survive. */
	fun readlistEntry(element: JsonElement): CollectionReadlistEntry? {
		val obj = element as? JsonObject ?: return null
		val label = string(obj["label"]) ?: return null
		val rel = string(obj["rel"]) ?: return null
		val href = string(obj["href"]) ?: return null
		return CollectionReadlistEntry(
			label = label,
			rel = rel,
			href = href,
			description = string(obj["description"]),
			plainHref = string(obj["plainHref"]),
			preferences = destination(obj["preferences"]),
			integrations = destination(obj["integrations"]),
			createReadlist = destination(obj["createReadlist"]),
		)
	}

	private fun destination(element: JsonElement?): ReadlistDestination? {
		val obj = element as? JsonObject ?: return null
		val label = string(obj["label"]) ?: return null
		val href = string(obj["href"]) ?: return null
		return ReadlistDestination(label = label, href = href)
	}

	private fun warning(element: JsonElement?): SirenWarning? {
		val obj = element as? JsonObject ?: return null
		val message = string(obj["message"]) ?: return null
		return SirenWarning(code = string(obj["code"]), message = message)
	}

	private fun articleProperties(element: JsonElement?): ArticleProperties? {
		val obj = element as? JsonObject ?: return null
		val id = string(obj["id"]) ?: return null
		val url = string(obj["url"]) ?: return null
		return ArticleProperties(
			id = id,
			url = url,
			title = string(obj["title"]),
			siteName = string(obj["siteName"]),
			excerpt = string(obj["excerpt"]),
			wordCount = int(obj["wordCount"]),
			imageUrl = string(obj["imageUrl"]),
			readTime = readTime(obj["readTime"]),
			status = string(obj["status"]),
			savedAt = string(obj["savedAt"]),
			readAt = string(obj["readAt"]),
			isRead = boolean(obj["isRead"]),
			messages = lossyList(obj["messages"], ::serverMessage),
			processing = runCatching { processing(obj["processing"]) }.getOrNull(),
			contentVersion = string(obj["contentVersion"]),
			kindLabel = string(obj["kindLabel"])?.takeIf { it.isNotBlank() },
			suggestion = string(obj["suggestion"])?.takeIf { it.isNotBlank() },
			via = runCatching { via(obj["via"]) }.getOrNull(),
			contentState = ContentState.of(string(obj["contentState"])),
		)
	}

	private fun via(element: JsonElement?): ArticleVia? {
		val obj = element as? JsonObject ?: return null
		val label = string(obj["label"])?.takeIf { it.isNotBlank() } ?: return null
		return ArticleVia(label = label, sender = runCatching { sender(obj["sender"]) }.getOrNull())
	}

	private fun sender(element: JsonElement?): ArticleSender? {
		val obj = element as? JsonObject ?: return null
		val name = string(obj["name"])?.takeIf { it.isNotBlank() } ?: return null
		val address = string(obj["address"])?.takeIf { it.isNotBlank() } ?: return null
		return ArticleSender(name = name, address = address)
	}

	private fun processing(element: JsonElement?): ArticleProcessing? {
		val obj = element as? JsonObject ?: return null
		val label = string(obj["label"]) ?: return null
		val refresh = obj["refresh"] as? JsonObject ?: return null
		val href = string(refresh["href"]) ?: return null
		val afterSeconds = int(refresh["afterSeconds"]) ?: return null
		return ArticleProcessing(
			label = label,
			estimate = crawlEstimate(obj["estimate"]),
			refreshHref = href,
			refreshAfterSeconds = afterSeconds,
		)
	}

	private fun crawlEstimate(element: JsonElement?): CrawlEstimate? {
		val obj = element as? JsonObject ?: return null
		val seconds = int(obj["seconds"])
		return when (string(obj["kind"])) {
			"quiet" -> {
				val reveal = int(obj["revealInSeconds"])
				if (reveal == null || seconds == null) null else CrawlEstimate.Quiet(revealInSeconds = reveal, seconds = seconds)
			}
			"counting" -> seconds?.let { CrawlEstimate.Counting(seconds = it) }
			"almost-there" -> CrawlEstimate.AlmostThere
			else -> null
		}
	}

	private fun readTime(element: JsonElement?): ReadTimeProperty? {
		val obj = element as? JsonObject ?: return null
		val value = string(obj["value"]) ?: return null
		val label = string(obj["label"]) ?: return null
		return ReadTimeProperty(value = value, label = label)
	}

	private fun <T> lossyList(element: JsonElement?, map: (JsonElement) -> T?): List<T>? {
		val array = element as? JsonArray ?: return null
		return array.mapNotNull { runCatching { map(it) }.getOrNull() }
	}

	private fun stringList(element: JsonElement?): List<String>? {
		val array = element as? JsonArray ?: return null
		return array.mapNotNull { string(it) }
	}

	private fun string(element: JsonElement?): String? {
		val primitive = element as? JsonPrimitive ?: return null
		return if (primitive.isString) primitive.content else null
	}

	private fun int(element: JsonElement?): Int? = (element as? JsonPrimitive)?.intOrNull

	private fun boolean(element: JsonElement?): Boolean? = (element as? JsonPrimitive)?.booleanOrNull

	/** A whole number decodes as a double, so render it without a trailing ".0" —
	 * the server's `"page": 2` must post as `"2"`, not `"2.0"`. */
	private fun fieldValue(element: JsonElement?): String? {
		val primitive = element as? JsonPrimitive ?: return null
		if (primitive.isString) return primitive.content
		val number = primitive.doubleOrNull ?: return null
		return if (number == Math.rint(number) && !number.isInfinite()) {
			number.toLong().toString()
		} else {
			number.toString()
		}
	}
}

// endregion

// region Domain model for the UI

/**
 * A saved article, flattened from a Siren entity for display and actions.
 *
 * `actions` and `links` carry everything the server advertised on the item, in
 * wire order: the row renders one control per actionable entry by iterating them
 * and never cherry-picks by name, so a newly-advertised item affordance renders
 * with no client change.
 */
data class Article(
	val id: String,
	val url: String,
	val title: String,
	val siteName: String?,
	val excerpt: String?,
	val imageUrl: String?,
	val readTimeLabel: String?,
	val isRead: Boolean,
	val savedAt: Instant?,
	val actions: List<SirenAction>,
	val links: List<SirenLink>,
	/** The href of the server-declared link for reading this item, followed when the
	 * row is tapped. Absent ⇒ the row is not openable. */
	val readHref: String?,
	val processing: ArticleProcessing?,
	val notice: String?,
	val contentVersion: String?,
	val kindLabel: String? = null,
	val suggestion: String? = null,
	val via: ArticleVia? = null,
	val originalUrl: String? = null,
	val uploadAgainLink: SirenLink? = null,
	val sourceEmailLink: SirenLink? = null,
	val contentState: ContentState? = null,
) {
	val isReadyToRead: Boolean get() = contentState == ContentState.Available

	/** The item's action controls, one per advertised action the client can invoke
	 * (an action with a usable href). Built by iterating — not by matching a known
	 * name — so the loop renders whatever the server offered. */
	val affordances: List<Affordance> get() = actions.mapNotNull { Affordance.of(it) }

	companion object {
		/** Builds a display model from a Siren entity, or null when the entity has no
		 * usable properties. */
		fun of(entity: SirenEntity): Article? {
			val props = entity.properties ?: return null
			val links = entity.links ?: emptyList()
			return Article(
				id = props.id,
				url = props.url,
				title = props.title?.takeIf { it.isNotEmpty() } ?: props.url,
				siteName = props.siteName,
				excerpt = props.excerpt,
				imageUrl = props.imageUrl,
				readTimeLabel = props.readTime?.label,
				// Prefer the server's explicit read-state; fall back to deriving it from
				// the status vocabulary only for an older server that doesn't emit it.
				isRead = props.isRead ?: (props.status == "read" || props.readAt != null),
				savedAt = props.savedAt?.let { SirenDate.parse(it) },
				actions = entity.actions ?: emptyList(),
				links = links,
				readHref = links.firstOrNull { it.rel.contains("read") }?.href,
				processing = props.processing,
				notice = props.messages.orEmpty().firstOrNull { it.isRenderable && it.type in NOTICE_TYPES }?.plainText,
				contentVersion = props.contentVersion,
				kindLabel = props.kindLabel,
				suggestion = props.suggestion,
				via = props.via,
				originalUrl = links.firstOrNull { it.rel.contains("original") }?.href?.takeIf { isWebUrl(it) },
				uploadAgainLink = links.firstOrNull { it.rel.contains("upload-again") && it.href != null },
				sourceEmailLink = links.firstOrNull { it.rel.contains("source-email") && it.href != null },
				contentState = props.contentState,
			)
		}
	}
}

private val NOTICE_TYPES = setOf("warning", "error")

private fun isWebUrl(raw: String): Boolean {
	val uri = runCatching { URI(raw) }.getOrNull() ?: return false
	val scheme = uri.scheme?.lowercase()
	return (scheme == "http" || scheme == "https") && !uri.host.isNullOrEmpty()
}

/**
 * A status tab advertised on a readlist collection. `isCurrent` is the server's
 * own mark (`rel == "current"`) for the tab the collection is showing, never
 * inferred from position. The Android list tracks tabs to pick its reload target
 * and to gate the shared-articles-drop row to the landing tab, and renders them as
 * the To Read / Read control. `id` is the href — the value the selection control's
 * tag equals.
 */
data class ReadlistTab(
	val label: String,
	val href: String,
	val isCurrent: Boolean,
) {
	val id: String get() = href

	companion object {
		fun of(entry: CollectionReadlistEntry): ReadlistTab =
			ReadlistTab(label = entry.label, href = entry.href, isCurrent = entry.rel == CURRENT_REL)
	}
}

/**
 * One of the reader's readlists as advertised on a collection: the server's
 * `label` and opaque `href`, plus whether the server marked it the current one
 * (`rel == "current"`). The client follows the href verbatim and never derives a
 * queue URL, mainline status, or ordering from the label or position.
 */
data class Readlist(
	val label: String,
	val href: String,
	val isCurrent: Boolean,
	val description: String? = null,
	val plainHref: String? = null,
	val preferences: ReadlistDestination? = null,
	val integrations: ReadlistDestination? = null,
	val createReadlist: ReadlistDestination? = null,
) {
	val identity: String get() = plainHref ?: href

	fun matches(chain: Iterable<String>): Boolean = identity in chain

	companion object {
		fun of(entry: CollectionReadlistEntry): Readlist =
			Readlist(
				label = entry.label,
				href = entry.href,
				isCurrent = entry.rel == CURRENT_REL,
				description = entry.description,
				plainHref = entry.plainHref,
				preferences = entry.preferences,
				integrations = entry.integrations,
				createReadlist = entry.createReadlist,
			)
	}
}

/** The `rel` the server uses to mark the tab/readlist a collection is showing. */
internal const val CURRENT_REL = "current"

/**
 * One advertised control the client renders — either a Siren action it invokes
 * (via the action's own href/method/fields) or a navigable link it opens. The
 * client renders one of these per advertised affordance by iterating the response;
 * it never gates a control behind a per-capability boolean. The label is the
 * server's `title`; presentation (icon, tint, role) is derived entirely
 * client-side from the action `name` / link `rel`, so an unknown affordance still
 * renders with a default presentation rather than vanishing.
 */
data class Affordance(
	val invocation: Invocation,
	/** The wire vocabulary the client maps to its own presentation — an action
	 * `name` or a link's first `rel`. Never used as a style string verbatim. */
	val token: String,
	/** The server's human label, used verbatim as the control's text and
	 * accessibility label. Falls back to a humanized token when the server sent no
	 * `title`, so a label-less affordance still renders a readable control. */
	val label: String,
	val id: String,
) {
	sealed interface Invocation {
		data class OfAction(val action: SirenAction) : Invocation
		data class OfLink(val link: SirenLink) : Invocation
	}

	val action: SirenAction? get() = (invocation as? Invocation.OfAction)?.action
	val link: SirenLink? get() = (invocation as? Invocation.OfLink)?.link

	companion object {
		/** Builds a control from an action, or null when the action has no usable href
		 * (an unactionable action produces no control — no phantom affordance). */
		fun of(action: SirenAction): Affordance? {
			if (action.href == null) return null
			return Affordance(
				invocation = Invocation.OfAction(action),
				token = action.name,
				label = action.title ?: humanize(action.name),
				id = "action:${action.name}",
			)
		}

		/** Builds a control from a navigable link, or null when the link has no href or
		 * no rel the client can key its presentation on. */
		fun of(link: SirenLink): Affordance? {
			if (link.href == null) return null
			val rel = link.rel.firstOrNull() ?: return null
			return Affordance(
				invocation = Invocation.OfLink(link),
				token = rel,
				label = link.title ?: humanize(rel),
				id = "link:$rel",
			)
		}

		/** Turns a wire token (`mark-read`, `archive_now`) into a human label when the
		 * server advertised no `title`: split on `-`/`_`, drop empty segments, then
		 * Title-Case each word. The same token must read identically across clients. */
		fun humanize(token: String): String =
			token.split('-', '_')
				.filter { it.isNotEmpty() }
				.joinToString(" ") { it.take(1).uppercase() + it.drop(1) }
	}
}

// endregion

/** Parses the server's ISO-8601 timestamps (with or without fractional seconds). */
object SirenDate {
	fun parse(value: String): Instant? =
		try {
			Instant.parse(value)
		} catch (_: DateTimeParseException) {
			null
		}
}

/**
 * Resolves a server-declared href to an absolute URL the client can act on, or
 * null when the href is unactionable. The client speaks two schemes — the web
 * origin (`http`/`https`) and its own deep-link scheme — and resolves a
 * scheme-less href against the server origin. A href carrying any other scheme is
 * a protocol the client doesn't understand, so it is treated as absent. One rule
 * in one place keeps every caller resolving hrefs identically.
 */
object Href {
	fun resolve(href: String, baseUrl: String): String? {
		val scheme = runCatching { URI(href).scheme }.getOrNull()?.lowercase()
			?: return "$baseUrl${if (href.startsWith("/")) href else "/$href"}"
		return when (scheme) {
			"http", "https", AppConfig.CALLBACK_SCHEME -> href
			else -> null
		}
	}

	/** Appends a query item to an already-resolved URL, preserving any query the URL
	 * already carries. Kept beside [resolve] so appending a client parameter (e.g.
	 * the reader's `platform=android`) shares one URL-building rule. */
	fun appending(url: String, name: String, value: String): String {
		val encodedName = java.net.URLEncoder.encode(name, "UTF-8")
		val encodedValue = java.net.URLEncoder.encode(value, "UTF-8")
		val document = url.substringBefore('#')
		val fragment = url.removePrefix(document)
		val separator = when {
			!document.contains('?') -> "?"
			document.endsWith('?') || document.endsWith('&') -> ""
			else -> "&"
		}
		return "$document$separator$encodedName=$encodedValue$fragment"
	}
}

/**
 * Reads a `Content-Type` header. One parser keeps every caller — the Siren-type
 * check, the JSON-body routing, and the slogan fetch — comparing the same essence,
 * so a `;charset=…` parameter or odd casing can never make two callers disagree
 * about what a response is.
 */
object MediaType {
	/** The lowercased media type without parameters — `application/json; charset=utf-8`
	 * → `application/json` — or null when the header is absent. */
	fun essenceOf(header: String?): String? =
		header?.substringBefore(';')?.trim()?.lowercase()

	fun matches(header: String?, mediaType: String): Boolean = essenceOf(header) == mediaType
}

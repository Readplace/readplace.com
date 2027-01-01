package com.readplace.android.core.media

import com.readplace.android.core.AccessToken
import com.readplace.android.core.EphemeralCookieJar
import com.readplace.android.core.OAuth
import com.readplace.android.core.OAuthTokens
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.RefreshToken
import com.readplace.android.core.ServerEndpoints
import com.readplace.android.core.TokenKey
import com.readplace.android.core.TokenStorage
import com.readplace.android.core.TokenStore
import kotlinx.coroutines.CoroutineDispatcher
import okhttp3.OkHttpClient

object MediaUploadFixtures {
	const val USER_AGENT = "Readplace/1 Android/16"

	class MemoryTokenStorage : TokenStorage {
		private val stored = mutableMapOf<TokenKey, String>()

		override fun readValue(key: TokenKey): Result<String?> = Result.success(stored[key])

		override fun setValue(key: TokenKey, value: String) {
			stored[key] = value
		}

		override fun removeValue(key: TokenKey) {
			stored.remove(key)
		}
	}

	fun signedInStore(access: String = "access-1"): TokenStore =
		TokenStore(MemoryTokenStorage()).apply { save(OAuthTokens(AccessToken(access), RefreshToken("refresh-1"))) }

	fun oauth(baseUrl: String, store: TokenStore): OAuth =
		OAuth(endpoints = ServerEndpoints(baseUrl), store = store, http = OkHttpClient(), nativeUserAgent = USER_AGENT)

	fun api(
		baseUrl: String,
		ioDispatcher: CoroutineDispatcher,
		store: TokenStore = signedInStore(),
		oauth: OAuth = oauth(baseUrl, store),
	): ReadplaceApi {
		val client = OkHttpClient.Builder().cookieJar(EphemeralCookieJar()).followRedirects(false).build()
		return ReadplaceApi(baseUrl, client, oauth, USER_AGENT, { "en-US" }, ioDispatcher)
	}

	fun tokenResponse(access: String): String =
		"""{ "access_token": "$access", "refresh_token": "refresh-2", "token_type": "Bearer", "expires_in": 3600 }"""

	fun collection(uploadHref: String? = "/upload"): String {
		val upload = uploadHref?.let { """, { "rel": ["upload"], "href": "$it" }""" } ?: ""
		return """{ "class": ["collection"], "properties": {}, "entities": [], "links": [{ "rel": ["self"], "href": "/queue" }$upload], "actions": [] }"""
	}

	const val BOOK_KIND =
		"""{ "name": "book", "description": "Book: EPUB, up to 200 MB.", "accepts": { "application/epub+zip": [".epub"] }, "uploadCeilingBytes": 209715200, "ceilingLabel": "200 MB" }"""
	const val AUDIO_KIND =
		"""{ "name": "audio", "description": "Audio: MP3 or M4A, up to 256 MB.", "accepts": { "audio/mpeg": [".mp3"], "audio/mp4": [".m4a"] }, "uploadCeilingBytes": 268435456, "ceilingLabel": "256 MB" }"""
	const val VIDEO_KIND =
		"""{ "name": "video", "description": "Video: MP4, up to 2 GB.", "accepts": { "video/mp4": [".mp4"] }, "uploadCeilingBytes": 2147483648, "ceilingLabel": "2 GB" }"""
	const val ALLOWANCE = "Audio and video files get a timestamped transcript, up to 20 minutes a day."

	fun entry(
		kinds: List<String> = listOf(BOOK_KIND, AUDIO_KIND, VIDEO_KIND),
		allowanceSeconds: Long? = 1250,
		stageHref: String = "/upload",
		withReadlists: Boolean = false,
	): String {
		val readlists = if (withReadlists) """, { "name": "readlists", "type": "hidden", "value": "" }""" else ""
		val seconds = allowanceSeconds?.let { """, "transcriptAllowanceSeconds": $it""" } ?: ""
		return """{ "class": ["upload"],
			"properties": { "heading": "Upload a book, an audio file, or a video", "kinds": [${kinds.joinToString(",")}], "transcriptAllowance": "$ALLOWANCE"$seconds },
			"links": [{ "rel": ["self"], "href": "/upload" }],
			"actions": [{ "name": "stage-upload", "href": "$stageHref", "method": "POST", "type": "application/x-www-form-urlencoded",
				"fields": [{ "name": "fileName", "type": "text" }, { "name": "byteLength", "type": "number" }$readlists] }] }"""
	}

	fun staged(id: String, storageUrl: String, withContent: Boolean = true, itemHref: String? = null): String {
		val item = itemHref?.let { """, { "rel": ["uploaded-item"], "href": "$it" }""" } ?: ""
		val content = if (withContent) {
			"""{ "name": "upload-content", "href": "$storageUrl", "method": "POST", "type": "multipart/form-data",
				"fields": [
					{ "name": "success_action_status", "type": "hidden", "value": "201" },
					{ "name": "key", "type": "hidden", "value": "pending/$id/original" },
					{ "name": "Policy", "type": "hidden", "value": "signed-policy" },
					{ "name": "file", "type": "file" } ] },"""
		} else {
			""
		}
		return """{ "class": ["upload-staged"], "links": [{ "rel": ["self"], "href": "/upload/$id" }$item],
			"actions": [ $content { "name": "confirm-received", "href": "/upload/$id/received", "method": "POST" } ] }"""
	}

	fun uploadedItem(id: String): String =
		"""{ "class": ["uploaded-item"], "links": [
			{ "rel": ["self"], "href": "/upload/$id/item" },
			{ "rel": ["related"], "href": "/queue/unnamed/view" },
			{ "rel": ["related"], "title": "Open it", "href": "/queue/abc/view" } ] }"""

	fun refusal(code: String?, message: String, retryAt: String? = null): String {
		val codeJson = code?.let { """ "code": "$it", "message": "$message",""" } ?: ""
		val retryJson = retryAt?.let { """, "retryAt": "$it"""" } ?: ""
		return """{ "class": ["error"], "properties": {$codeJson "messages": [{ "type": "error", "content": { "type": "text/html", "body": "$message" } }]$retryJson } }"""
	}
}

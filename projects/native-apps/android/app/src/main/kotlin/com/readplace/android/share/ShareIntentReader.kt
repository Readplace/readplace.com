package com.readplace.android.share

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import com.readplace.android.core.media.SharedFileFacts
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Flattens a share Intent into the plain [SharedItems] the extractor triages. The
 * Intent's own extras form the first item — `EXTRA_SUBJECT` is the host's caption
 * for it, `EXTRA_TEXT` its plain-text attachment, `EXTRA_STREAM` its files — and
 * each clip item follows as an item of its own, because a host can deliver the PDF
 * file and the page URL as separate items. A `content:` stream is never a URL to
 * save — it is a document whose bytes are read later, lazily, and only under the
 * byte ceiling. Describing a book, audio or video file asks its provider, which
 * can block, so [read] runs off the main thread.
 */
class ShareIntentReader(
	private val resolver: ContentResolver,
	private val facts: (String) -> SharedFileFacts,
) {
	fun read(intent: Intent): SharedItems {
		val clip = intent.clipData
		val clipItems = (0 until (clip?.itemCount ?: 0)).mapNotNull { clip?.getItemAt(it) }
		val streams = streams(intent).distinct()
		val inClipOnly = clipItems.mapNotNull { it.uri }.distinct() - streams.toSet()

		val media = (streams + inClipOnly).mapNotNull { uri -> mediaFile(uri, intent.type)?.let { uri to it } }.toMap()
		val uploadsEveryFile = intent.action == Intent.ACTION_SEND_MULTIPLE && media.isNotEmpty()
		fun item(contentText: String?, texts: List<String>, uris: List<Uri>): SharedItem {
			val files = if (uploadsEveryFile) uris.filter { it.scheme == ContentResolver.SCHEME_CONTENT } else uris.filter { it in media }
			val (pdfs, others) = (uris - files.toSet()).partition { isPdf(it, intent.type) }
			return SharedItem(
				contentText = contentText,
				urls = others.map { it.toString() },
				texts = texts,
				pdfs = pdfs.map { ContentPdf(resolver, it) },
				mediaFiles = files.map { media[it] ?: SharedMediaFile.described(it.toString(), facts) },
			)
		}

		val own = item(
			contentText = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.takeIf { it.isNotBlank() },
			texts = listOfNotNull(intent.getStringExtra(Intent.EXTRA_TEXT)),
			uris = streams,
		)
		val clipped = clipItems.map { clipItem ->
			item(contentText = null, texts = listOfNotNull(clipItem.text?.toString()), uris = listOfNotNull(clipItem.uri).filter { it in inClipOnly })
		}
		return SharedItems(listOf(own) + clipped)
	}

	private fun streams(intent: Intent): List<Uri> =
		when (intent.action) {
			Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
			Intent.ACTION_SEND_MULTIPLE ->
				IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
			else -> emptyList()
		}

	private fun mediaFile(uri: Uri, intentType: String?): SharedMediaFile? {
		if (uri.scheme != ContentResolver.SCHEME_CONTENT || isPdf(uri, intentType)) return null
		val described = try {
			facts(uri.toString())
		} catch (_: SecurityException) {
			return null
		} catch (_: IllegalArgumentException) {
			return null
		}
		return SharedMediaFile.of(
			uri = uri.toString(),
			displayName = described.displayName,
			mimeType = described.mimeType ?: intentType,
			byteLength = described.byteLength,
		)
	}

	private fun isPdf(uri: Uri, intentType: String?): Boolean {
		if (uri.scheme != ContentResolver.SCHEME_CONTENT && uri.scheme != ContentResolver.SCHEME_FILE) return false
		val type = resolver.getType(uri) ?: intentType
		return type == PDF_MEDIA_TYPE
	}

	private class ContentPdf(
		private val resolver: ContentResolver,
		private val uri: Uri,
	) : SharedPdf {
		override val suggestedName: String?
			get() = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
				if (cursor.moveToFirst()) cursor.getString(0) else null
			}

		/** The size is checked against the ceiling before any bytes are read, and
		 * again while streaming, so an oversize document is refused rather than loaded. */
		override suspend fun bytes(maxBytes: Long): ByteArray? = withContext(Dispatchers.IO) {
			val announced = resolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { cursor ->
				if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getLong(0) else null
			}
			if (announced != null && announced > maxBytes) return@withContext null
			resolver.openInputStream(uri)?.use { input ->
				val buffer = java.io.ByteArrayOutputStream()
				val chunk = ByteArray(64 * 1024)
				var total = 0L
				while (true) {
					val read = input.read(chunk)
					if (read < 0) break
					total += read
					if (total > maxBytes) return@withContext null
					buffer.write(chunk, 0, read)
				}
				buffer.toByteArray()
			}
		}
	}

	private companion object {
		const val PDF_MEDIA_TYPE = "application/pdf"
	}
}

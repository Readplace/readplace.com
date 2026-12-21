package com.readplace.android.media

import android.content.ContentResolver
import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import com.readplace.android.core.media.SharedFileFacts
import com.readplace.android.core.media.SharedFileReader
import java.io.FileNotFoundException
import java.io.InputStream

class SharedFileSource(private val context: Context) : SharedFileReader {
	private val resolver: ContentResolver get() = context.contentResolver

	override fun facts(uri: String): SharedFileFacts {
		val parsed = Uri.parse(uri)
		val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
		val row = resolver.query(parsed, columns, null, null, null)?.use { cursor ->
			if (!cursor.moveToFirst()) return@use null
			val name = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 && !cursor.isNull(it) }?.let(cursor::getString)
			val size = cursor.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !cursor.isNull(it) }?.let(cursor::getLong)
			name to size
		}
		return SharedFileFacts(displayName = row?.first, mimeType = resolver.getType(parsed), byteLength = row?.second)
	}

	override fun byteLength(uri: String): Long? =
		facts(uri).byteLength ?: descriptorLength(uri)

	override fun open(uri: String): InputStream =
		resolver.openInputStream(Uri.parse(uri)) ?: throw FileNotFoundException("The provider gave no stream.")

	override fun durationSeconds(uri: String): Double? {
		val retriever = MediaMetadataRetriever()
		return try {
			retriever.setDataSource(context, Uri.parse(uri))
			retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.let { it / MILLIS_PER_SECOND }
		} catch (_: RuntimeException) {
			null
		} finally {
			retriever.release()
		}
	}

	private fun descriptorLength(uri: String): Long? =
		try {
			resolver.openAssetFileDescriptor(Uri.parse(uri), "r")?.use { it.length.takeIf { length -> length >= 0 } }
		} catch (_: FileNotFoundException) {
			null
		}

	private companion object {
		const val MILLIS_PER_SECOND = 1000.0
	}
}

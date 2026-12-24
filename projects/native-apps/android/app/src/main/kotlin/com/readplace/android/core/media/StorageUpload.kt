package com.readplace.android.core.media

import com.readplace.android.core.SirenAction
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

sealed class FileReadFailure(message: String) : IOException(message)

class StreamLengthMismatch : FileReadFailure("The file's length changed while it was read.")

class UnreadableFile : FileReadFailure("The shared file could not be opened.")

sealed interface StorageAnswer {
	data object Stored : StorageAnswer
	data class Refused(val status: Int) : StorageAnswer
}

class StorageUpload(cleartextPolicy: Interceptor, private val ioDispatcher: CoroutineDispatcher) {
	private val http: OkHttpClient = OkHttpClient.Builder()
		.addNetworkInterceptor(cleartextPolicy)
		.followRedirects(false)
		.followSslRedirects(false)
		.retryOnConnectionFailure(false)
		.callTimeout(0, TimeUnit.SECONDS)
		.readTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
		.writeTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
		.build()

	suspend fun send(
		form: SirenAction,
		fileName: String,
		byteLength: Long,
		open: () -> InputStream,
		onProgress: (Long) -> Unit,
	): StorageAnswer {
		val url = form.href?.toHttpUrlOrNull() ?: throw IOException("The storage form has no address.")
		val fields = form.fields.orEmpty()
		val fileField = fields.first { it.type == FILE_FIELD_TYPE }
		val body = MultipartBody.Builder().setType(MultipartBody.FORM).apply {
			for (field in fields) {
				if (field.type != FILE_FIELD_TYPE) addFormDataPart(field.name, field.value.orEmpty())
			}
			addFormDataPart(fileField.name, fileName, FileBody(byteLength, open, onProgress))
		}.build()
		val request = Request.Builder().url(url).post(body).build()
		val status = withContext(ioDispatcher) { statusOf(request) }
		return if (status == STORED) StorageAnswer.Stored else StorageAnswer.Refused(status)
	}

	private suspend fun statusOf(request: Request): Int =
		suspendCancellableCoroutine { continuation ->
			val call = http.newCall(request)
			continuation.invokeOnCancellation { call.cancel() }
			call.enqueue(
				object : Callback {
					override fun onFailure(call: Call, e: IOException) {
						continuation.resumeWithException(e)
					}

					override fun onResponse(call: Call, response: Response) {
						val code = response.use { it.code }
						continuation.resume(code)
					}
				},
			)
		}

	private class FileBody(
		private val length: Long,
		private val open: () -> InputStream,
		private val onProgress: (Long) -> Unit,
	) : RequestBody() {
		override fun contentType(): MediaType = OCTET_STREAM

		override fun contentLength(): Long = length

		override fun isOneShot(): Boolean = true

		override fun writeTo(sink: BufferedSink) {
			try {
				copyTo(sink)
			} catch (_: SecurityException) {
				throw UnreadableFile()
			} catch (_: FileNotFoundException) {
				throw UnreadableFile()
			}
		}

		private fun copyTo(sink: BufferedSink) {
			open().use { input ->
				val chunk = ByteArray(CHUNK_BYTES)
				var sent = 0L
				while (true) {
					val read = input.read(chunk)
					if (read < 0) break
					sent += read
					if (sent > length) throw StreamLengthMismatch()
					sink.write(chunk, 0, read)
					onProgress(sent)
				}
				if (sent != length) throw StreamLengthMismatch()
			}
		}
	}

	private companion object {
		const val STORED = 201
		const val FILE_FIELD_TYPE = "file"
		const val CHUNK_BYTES = 64 * 1024
		const val TIMEOUT_SECONDS = 60L
		val OCTET_STREAM = "application/octet-stream".toMediaType()
	}
}

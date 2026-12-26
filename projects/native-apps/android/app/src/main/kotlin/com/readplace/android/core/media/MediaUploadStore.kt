package com.readplace.android.core.media

import com.readplace.android.core.SirenLink
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

@Serializable
@JvmInline
value class MediaUploadId(val raw: String)

enum class MediaUploadPhase { WAITING, SENDING, CONFIRMING, DONE, FAILED }

enum class MediaUploadFailure {
	SERVER_REFUSED,
	SHARE_AGAIN,
	SIGN_IN_AGAIN,
	MAY_ALREADY_BE_SAVED,
	UNSUPPORTED_TYPE,
	TOO_LARGE,
	EMPTY,
	TOO_LONG,
	NO_UPLOAD_LINK,
	FILE_UNREADABLE,
}

@Serializable
data class MediaUploadRecord(
	val id: MediaUploadId,
	val jobId: Int,
	val uri: String,
	val fileName: String,
	val byteLength: Long?,
	val readlists: Set<String> = emptySet(),
	val phase: MediaUploadPhase = MediaUploadPhase.WAITING,
	val scheduled: Boolean = false,
	val selfHref: String? = null,
	val itemHref: String? = null,
	val confirmHref: String? = null,
	val confirmMethod: String? = null,
	val stagedAt: Long? = null,
	val confirmSentAt: Long? = null,
	val sends: Int = 0,
	val jobRuns: Int = 0,
	val failure: MediaUploadFailure? = null,
	val detail: String? = null,
	val canRetry: Boolean = false,
	val retryConfirmOnly: Boolean = false,
	val openTitle: String? = null,
	val openHref: String? = null,
	val createdAt: Long,
) {
	val isStaged: Boolean get() = selfHref != null && confirmHref != null
	val openLink: SirenLink? get() = openHref?.let { SirenLink(rel = listOf("related"), href = it, title = openTitle) }
	val isSettled: Boolean get() = phase == MediaUploadPhase.DONE || phase == MediaUploadPhase.FAILED
}

data class MediaUploadSnapshot(
	val records: List<MediaUploadRecord>,
	val sent: Map<MediaUploadId, Long>,
)

class MediaUploadStore(filesRoot: File) {
	private val directory = File(filesRoot, DIRECTORY)
	private val lock = Any()
	private val claimed = mutableSetOf<MediaUploadId>()
	private val hosted = mutableSetOf<MediaUploadId>()
	private val state = MutableStateFlow(MediaUploadSnapshot(records = loadAll(), sent = emptyMap()))

	val snapshots: StateFlow<MediaUploadSnapshot> = state.asStateFlow()

	val records: List<MediaUploadRecord> get() = state.value.records

	val progress: Map<MediaUploadId, Long> get() = state.value.sent

	fun create(uri: String, fileName: String, byteLength: Long?, readlists: Set<String>, now: Long): MediaUploadRecord =
		synchronized(lock) {
			val jobId = (records.maxOfOrNull { it.jobId } ?: FIRST_JOB_ID - 1) + 1
			val record = MediaUploadRecord(
				id = MediaUploadId(UUID.randomUUID().toString()),
				jobId = jobId,
				uri = uri,
				fileName = fileName,
				byteLength = byteLength,
				readlists = readlists,
				createdAt = now,
			)
			write(record)
			state.value = state.value.copy(records = records + record)
			record
		}

	fun get(id: MediaUploadId): MediaUploadRecord? = records.firstOrNull { it.id == id }

	fun update(id: MediaUploadId, change: (MediaUploadRecord) -> MediaUploadRecord): MediaUploadRecord? =
		synchronized(lock) {
			val current = get(id) ?: return null
			val changed = change(current)
			write(changed)
			state.value = state.value.copy(records = records.map { if (it.id == id) changed else it })
			changed
		}

	fun delete(id: MediaUploadId): Unit =
		synchronized(lock) {
			File(directory, "${id.raw}.json").delete()
			state.value = MediaUploadSnapshot(records = records.filterNot { it.id == id }, sent = progress - id)
		}

	fun purgeAll(): Unit =
		synchronized(lock) {
			directory.deleteRecursively()
			state.value = MediaUploadSnapshot(records = emptyList(), sent = emptyMap())
			claimed.clear()
			hosted.clear()
		}

	fun claim(id: MediaUploadId): Boolean =
		synchronized(lock) {
			if (get(id) == null) return false
			claimed.add(id)
		}

	fun release(id: MediaUploadId): Unit = synchronized(lock) { claimed.remove(id) }

	fun isClaimed(id: MediaUploadId): Boolean = synchronized(lock) { id in claimed }

	fun host(id: MediaUploadId): Unit = synchronized(lock) { hosted.add(id) }

	fun unhost(id: MediaUploadId): Unit = synchronized(lock) { hosted.remove(id) }

	fun isHosted(id: MediaUploadId): Boolean = synchronized(lock) { id in hosted }

	fun reportProgress(id: MediaUploadId, bytes: Long): Unit =
		synchronized(lock) {
			if (get(id) != null) state.value = state.value.copy(sent = progress + (id to bytes))
		}

	private fun write(record: MediaUploadRecord) {
		Files.createDirectories(directory.toPath())
		val staged = File(directory, "${record.id.raw}.json.tmp")
		staged.writeText(Json.encodeToString(MediaUploadRecord.serializer(), record))
		Files.move(
			staged.toPath(),
			File(directory, "${record.id.raw}.json").toPath(),
			StandardCopyOption.ATOMIC_MOVE,
			StandardCopyOption.REPLACE_EXISTING,
		)
	}

	private fun loadAll(): List<MediaUploadRecord> =
		directory.listFiles().orEmpty()
			.filter { it.extension == "json" }
			.mapNotNull(::decoded)
			.sortedWith { first, second -> first.createdAt.compareTo(second.createdAt) }

	private fun decoded(file: File): MediaUploadRecord? =
		try {
			Json.decodeFromString(MediaUploadRecord.serializer(), file.readText())
		} catch (_: IOException) {
			null
		} catch (_: SerializationException) {
			null
		}

	private companion object {
		const val DIRECTORY = "media-uploads"
		const val FIRST_JOB_ID = 7_300_000
	}
}

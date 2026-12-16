package com.readplace.android.core.media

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

/** Why an upload failed, as a code: the words are chosen when it is shown. */
enum class MediaUploadFailure {
	/** The server refused it; [MediaUploadRecord.detail] holds the server's words. */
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

/**
 * One file upload. The signed storage form is never stored: it is a credential,
 * and a run that lost it stages again. [confirmSentAt] is set just before a
 * confirm goes out and cleared when any HTTP answer comes back, so a value that
 * survives means the answer was lost and the item may already be in the list.
 */
@Serializable
data class MediaUploadRecord(
	val id: MediaUploadId,
	val jobId: Int,
	val uri: String,
	val fileName: String,
	val byteLength: Long?,
	val phase: MediaUploadPhase = MediaUploadPhase.WAITING,
	val scheduled: Boolean = false,
	val selfHref: String? = null,
	val confirmHref: String? = null,
	val confirmMethod: String? = null,
	val stagedAt: Long? = null,
	val confirmSentAt: Long? = null,
	val sends: Int = 0,
	val failure: MediaUploadFailure? = null,
	/** Server-authored or served text that goes with [failure]. */
	val detail: String? = null,
	val canRetry: Boolean = false,
	/** Set by **Try again** after a refusal that kept the staged upload: the run
	 * only confirms, because the file may no longer be readable. */
	val retryConfirmOnly: Boolean = false,
	val createdAt: Long,
) {
	val isStaged: Boolean get() = selfHref != null && confirmHref != null
	val isSettled: Boolean get() = phase == MediaUploadPhase.DONE || phase == MediaUploadPhase.FAILED
}

data class MediaUploadSnapshot(
	val records: List<MediaUploadRecord>,
	val sent: Map<MediaUploadId, Long>,
)

/**
 * The uploads of this install, one JSON file each. Every change happens under one
 * lock, and only to a record that still exists, so a worker that finishes after
 * sign-out purged the folder cannot write the first reader's file name back.
 */
class MediaUploadStore(filesRoot: File) {
	private val directory = File(filesRoot, DIRECTORY)
	private val lock = Any()
	private val claimed = mutableSetOf<MediaUploadId>()
	private val state = MutableStateFlow(MediaUploadSnapshot(records = loadAll(), sent = emptyMap()))

	/** The records and the bytes sent, changing together. */
	val snapshots: StateFlow<MediaUploadSnapshot> = state.asStateFlow()

	val records: List<MediaUploadRecord> get() = state.value.records

	/** Bytes of the body sent so far, per upload. Kept in memory only. */
	val progress: Map<MediaUploadId, Long> get() = state.value.sent

	fun create(uri: String, fileName: String, byteLength: Long?, now: Long): MediaUploadRecord =
		synchronized(lock) {
			val jobId = (records.maxOfOrNull { it.jobId } ?: FIRST_JOB_ID - 1) + 1
			val record = MediaUploadRecord(
				id = MediaUploadId(UUID.randomUUID().toString()),
				jobId = jobId,
				uri = uri,
				fileName = fileName,
				byteLength = byteLength,
				createdAt = now,
			)
			write(record)
			state.value = state.value.copy(records = records + record)
			record
		}

	fun get(id: MediaUploadId): MediaUploadRecord? = records.firstOrNull { it.id == id }

	/** Applies [change] only when the record still exists; null when it does not. */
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
		}

	/** Gives the record to one worker. False when it is gone or already claimed. */
	fun claim(id: MediaUploadId): Boolean =
		synchronized(lock) {
			if (get(id) == null) return false
			claimed.add(id)
		}

	/** Called once the worker's last network call has returned. */
	fun release(id: MediaUploadId): Unit = synchronized(lock) { claimed.remove(id) }

	fun isClaimed(id: MediaUploadId): Boolean = synchronized(lock) { id in claimed }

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
			.sortedBy { it.createdAt }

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

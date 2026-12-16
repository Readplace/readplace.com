package com.readplace.android.core.media

import com.readplace.android.core.ApiError
import com.readplace.android.core.OAuthError
import com.readplace.android.core.ReadplaceApi
import com.readplace.android.core.SirenAction
import com.readplace.android.core.StagedUpload
import com.readplace.android.core.UploadEntry
import com.readplace.android.core.UploadRefused
import com.readplace.android.core.UploadState
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.IOException

/** How a run ended, for the host that runs it. */
sealed interface MediaRunResult {
	/** The record is DONE or FAILED. */
	data object Settled : MediaRunResult

	/** The record is kept: the server answered 5xx or there was no connection. */
	data object RetryLater : MediaRunResult

	/** Nothing to do, or sign-out is purging: nothing was written. */
	data object Stopped : MediaRunResult
}

/**
 * Sends one shared file: stage it, send the body to storage, confirm it. The same
 * on every host. Every step is written to the record before it happens, so a run
 * that dies part way through is picked up by the next one from what the record
 * says. Two rules keep one share to one item: a confirm is never in flight twice,
 * and a confirm whose answer was lost is followed by a read of the upload's state,
 * never by a new stage.
 */
class SendMediaFile(
	private val store: MediaUploadStore,
	private val api: ReadplaceApi,
	private val storage: StorageUpload,
	private val files: SharedFileReader,
	private val ioDispatcher: CoroutineDispatcher,
	private val now: () -> Long,
	private val recordSave: () -> Unit,
) {
	private class Settle(val result: MediaRunResult) : Exception()

	/** Runs until the record settles, waiting for a connection through
	 * [awaitNetwork] when a run could not reach the server. */
	suspend fun runUntilSettled(id: MediaUploadId, awaitNetwork: suspend () -> Boolean): MediaRunResult {
		while (true) {
			val result = run(id)
			if (result != MediaRunResult.RetryLater) return result
			if (!awaitNetwork()) {
				fail(id, MediaUploadFailure.SHARE_AGAIN)
				return MediaRunResult.Settled
			}
		}
	}

	suspend fun run(id: MediaUploadId): MediaRunResult {
		if (!store.claim(id)) return MediaRunResult.Stopped
		try {
			return attempt(id)
		} catch (settle: Settle) {
			return settle.result
		} catch (_: OAuthError.SessionChanged) {
			return MediaRunResult.Stopped
		} catch (_: ApiError.NoToken) {
			return MediaRunResult.Stopped
		} finally {
			withContext(NonCancellable) { store.release(id) }
		}
	}

	private suspend fun attempt(id: MediaUploadId): MediaRunResult {
		val record = store.get(id)
		if (record == null || record.isSettled) return MediaRunResult.Stopped
		if (record.confirmSentAt != null) return resolveLostConfirm(record)
		if (record.isStaged && record.phase != MediaUploadPhase.WAITING) {
			return confirm(record, form = null, hadLostConfirm = false)
		}
		return stageAndSend(record)
	}

	private suspend fun stageAndSend(start: MediaUploadRecord): MediaRunResult {
		val entry = loadEntry(start.id)
		val length = start.byteLength ?: readFile(start.id) { files.byteLength(start.uri) ?: countBytes(start.uri) }
		val duration = if (MediaFileCheck.extensionOf(start.fileName).equals(BOOK_EXTENSION, ignoreCase = true)) {
			null
		} else {
			withContext(ioDispatcher) { files.durationSeconds(start.uri) }
		}
		MediaFileCheck.refusal(entry, start.fileName, length, duration)?.let { refusal ->
			return refuse(start.id, refusal)
		}
		val sized = store.update(start.id) { it.copy(byteLength = length) } ?: return MediaRunResult.Stopped
		val staged = stage(sized, entry.stage)
		return send(staged.first, staged.second, entry.stage, stagedAgain = false)
	}

	private suspend fun stage(record: MediaUploadRecord, stageAction: SirenAction): Pair<MediaUploadRecord, StagedUpload> {
		val length = checkNotNull(record.byteLength)
		val staged = reachServer(record.id) { api.stageUpload(stageAction, record.fileName, length) }
		val updated = store.update(record.id) {
			it.copy(
				phase = MediaUploadPhase.SENDING,
				selfHref = staged.selfHref,
				confirmHref = staged.confirm.href,
				confirmMethod = staged.confirm.method,
				stagedAt = now(),
				confirmSentAt = null,
			)
		} ?: throw Settle(MediaRunResult.Stopped)
		return updated to staged
	}

	private suspend fun send(
		start: MediaUploadRecord,
		staged: StagedUpload,
		stageAction: SirenAction,
		stagedAgain: Boolean,
	): MediaRunResult {
		val form = staged.content ?: return confirm(start, form = null, hadLostConfirm = false)
		if (start.sends >= MAX_SENDS) return fail(start.id, MediaUploadFailure.SHARE_AGAIN)
		val record = store.update(start.id) { it.copy(phase = MediaUploadPhase.SENDING, sends = it.sends + 1) } ?: return MediaRunResult.Stopped
		val length = checkNotNull(record.byteLength)
		val answer = try {
			storage.send(
				form = form,
				fileName = record.fileName,
				byteLength = length,
				open = { files.open(record.uri) },
				onProgress = { store.reportProgress(record.id, it) },
			)
		} catch (_: FileReadFailure) {
			return fail(record.id, MediaUploadFailure.SHARE_AGAIN)
		} catch (_: IOException) {
			null
		}
		if (answer is StorageAnswer.Refused && answer.status in CLIENT_ERRORS) {
			if (stagedAgain) return fail(record.id, MediaUploadFailure.SHARE_AGAIN)
			val restaged = stage(record, stageAction)
			return send(restaged.first, restaged.second, stageAction, stagedAgain = true)
		}
		return confirm(record, form = form, hadLostConfirm = false, stageAction = stageAction, stagedAgain = stagedAgain)
	}

	private suspend fun confirm(
		start: MediaUploadRecord,
		form: SirenAction?,
		hadLostConfirm: Boolean,
		stageAction: SirenAction? = null,
		stagedAgain: Boolean = false,
	): MediaRunResult {
		val confirming = { record: MediaUploadRecord ->
			record.copy(phase = MediaUploadPhase.CONFIRMING, confirmSentAt = now(), failure = null, detail = null, canRetry = false)
		}
		val sending = store.update(start.id, confirming) ?: return MediaRunResult.Stopped
		val action = confirmAction(sending)
		try {
			api.confirmUpload(action)
		} catch (refused: UploadRefused) {
			val answered = store.update(sending.id) { it.copy(confirmSentAt = null) } ?: return MediaRunResult.Stopped
			return afterRefusedConfirm(answered, refused, form, hadLostConfirm, stageAction, stagedAgain)
		} catch (_: ApiError.Unauthorized) {
			store.update(sending.id) { it.copy(confirmSentAt = null) }
			return fail(sending.id, MediaUploadFailure.SIGN_IN_AGAIN)
		} catch (_: IOException) {
			return resolveLostConfirm(store.get(sending.id) ?: return MediaRunResult.Stopped)
		}
		return accepted(sending.id)
	}

	private suspend fun afterRefusedConfirm(
		record: MediaUploadRecord,
		refused: UploadRefused,
		form: SirenAction?,
		hadLostConfirm: Boolean,
		stageAction: SirenAction?,
		stagedAgain: Boolean,
	): MediaRunResult {
		if (refused.status >= SERVER_ERRORS) return MediaRunResult.RetryLater
		if (refused.status == UNAUTHORIZED) return fail(record.id, MediaUploadFailure.SIGN_IN_AGAIN)
		if (refused.status == 409 && refused.code == NOT_RECEIVED) {
			val stagedAt = record.stagedAt
			if (form != null && stagedAt != null && now() - stagedAt < FORM_LIFETIME_MILLIS) {
				val held = StagedUpload(selfHref = checkNotNull(record.selfHref), content = form, confirm = confirmAction(record))
				return send(record, held, checkNotNull(stageAction), stagedAgain)
			}
			return restageAndSend(record)
		}
		if (refused.status == 404) {
			if (hadLostConfirm) return fail(record.id, MediaUploadFailure.MAY_ALREADY_BE_SAVED)
			if (record.retryConfirmOnly) return fail(record.id, MediaUploadFailure.SHARE_AGAIN)
			return restageAndSend(record)
		}
		return serverRefusal(record.id, refused, canRetry = refused.status == 403 || refused.code in RETRYABLE_CODES)
	}

	private suspend fun restageAndSend(record: MediaUploadRecord): MediaRunResult {
		val entry = loadEntry(record.id)
		val restaged = stage(record, entry.stage)
		return send(restaged.first, restaged.second, entry.stage, stagedAgain = false)
	}

	/** A confirm went out and no answer came back. The server stops working on a
	 * confirm after 30 seconds, so after twice that its state says what happened. */
	private suspend fun resolveLostConfirm(record: MediaUploadRecord): MediaRunResult {
		val sentAt = checkNotNull(record.confirmSentAt)
		val wait = sentAt + LOST_CONFIRM_WAIT_MILLIS - now()
		if (wait > 0) delay(wait)
		val state = reachServer(record.id) { api.uploadState(checkNotNull(record.selfHref)) }
		return when (state) {
			UploadState.Accepted -> accepted(record.id)
			is UploadState.Failed -> serverRefusal(record.id, state.refusal, canRetry = false)
			UploadState.Gone -> fail(record.id, MediaUploadFailure.MAY_ALREADY_BE_SAVED)
			is UploadState.Staged -> confirm(record, form = null, hadLostConfirm = true)
		}
	}

	private fun accepted(id: MediaUploadId): MediaRunResult {
		store.update(id) {
			it.copy(phase = MediaUploadPhase.DONE, confirmSentAt = null, failure = null, detail = null, canRetry = false, retryConfirmOnly = false)
		} ?: return MediaRunResult.Stopped
		recordSave()
		return MediaRunResult.Settled
	}

	private suspend fun loadEntry(id: MediaUploadId): UploadEntry {
		val href = reachServer(id) { api.loadReadlist() }.uploadHref
			?: throw Settle(fail(id, MediaUploadFailure.NO_UPLOAD_LINK))
		return reachServer(id) { api.uploadEntry(href) }
	}

	/** Runs a request to the Readplace server. A 5xx or a lost connection keeps the
	 * record for a later run; anything else the server refused fails it. */
	private suspend fun <T> reachServer(id: MediaUploadId, request: suspend () -> T): T {
		try {
			return request()
		} catch (refused: UploadRefused) {
			if (refused.status >= SERVER_ERRORS) throw Settle(MediaRunResult.RetryLater)
			if (refused.status == UNAUTHORIZED) throw Settle(fail(id, MediaUploadFailure.SIGN_IN_AGAIN))
			throw Settle(serverRefusal(id, refused, canRetry = false))
		} catch (_: ApiError.Unauthorized) {
			throw Settle(fail(id, MediaUploadFailure.SIGN_IN_AGAIN))
		} catch (error: ApiError.Server) {
			if (error.status >= SERVER_ERRORS) throw Settle(MediaRunResult.RetryLater)
			throw Settle(fail(id, MediaUploadFailure.SERVER_REFUSED, error.message))
		} catch (error: ApiError.Refused) {
			throw Settle(fail(id, MediaUploadFailure.SERVER_REFUSED, error.message))
		} catch (error: ApiError.Decoding) {
			throw Settle(fail(id, MediaUploadFailure.SERVER_REFUSED, error.message))
		} catch (error: ApiError.UnsupportedMediaType) {
			throw Settle(fail(id, MediaUploadFailure.SERVER_REFUSED, error.message))
		} catch (_: IOException) {
			throw Settle(MediaRunResult.RetryLater)
		}
	}

	private suspend fun <T> readFile(id: MediaUploadId, read: () -> T): T =
		try {
			withContext(ioDispatcher) { read() }
		} catch (_: IOException) {
			throw Settle(fail(id, MediaUploadFailure.SHARE_AGAIN))
		} catch (_: SecurityException) {
			throw Settle(fail(id, MediaUploadFailure.SHARE_AGAIN))
		}

	private fun countBytes(uri: String): Long =
		files.open(uri).use { input ->
			val chunk = ByteArray(COUNT_CHUNK_BYTES)
			var total = 0L
			while (true) {
				val read = input.read(chunk)
				if (read < 0) break
				total += read
			}
			total
		}

	private fun refuse(id: MediaUploadId, refusal: MediaRefusal): MediaRunResult =
		when (refusal) {
			is MediaRefusal.UnsupportedType -> fail(id, MediaUploadFailure.UNSUPPORTED_TYPE, refusal.descriptions.joinToString("\n"))
			is MediaRefusal.TooLarge -> fail(id, MediaUploadFailure.TOO_LARGE, refusal.description)
			MediaRefusal.Empty -> fail(id, MediaUploadFailure.EMPTY)
			is MediaRefusal.TooLong -> fail(id, MediaUploadFailure.TOO_LONG, refusal.allowance)
		}

	private fun serverRefusal(id: MediaUploadId, refused: UploadRefused, canRetry: Boolean): MediaRunResult =
		fail(id, MediaUploadFailure.SERVER_REFUSED, detail = refused.plainMessage, canRetry = canRetry)

	private fun fail(id: MediaUploadId, failure: MediaUploadFailure, detail: String? = null, canRetry: Boolean = false): MediaRunResult {
		store.update(id) {
			it.copy(
				phase = MediaUploadPhase.FAILED,
				failure = failure,
				detail = detail,
				canRetry = canRetry,
				retryConfirmOnly = false,
			)
		} ?: return MediaRunResult.Stopped
		return MediaRunResult.Settled
	}

	private fun confirmAction(record: MediaUploadRecord): SirenAction =
		SirenAction(
			name = CONFIRM_ACTION,
			href = checkNotNull(record.confirmHref),
			method = record.confirmMethod ?: "POST",
			title = null,
			type = null,
			fields = null,
		)

	private val UploadRefused.plainMessage: String? get() = messages.joinToString("\n") { it.plainText }.ifEmpty { null }

	private companion object {
		const val MAX_SENDS = 3
		const val BOOK_EXTENSION = ".epub"
		const val CONFIRM_ACTION = "confirm-received"
		const val NOT_RECEIVED = "upload_not_received"
		val RETRYABLE_CODES = setOf("transcript-quota", "book-quota")
		val CLIENT_ERRORS = 400..499
		const val UNAUTHORIZED = 401
		const val SERVER_ERRORS = 500
		const val FORM_LIFETIME_MILLIS = 60L * 60 * 1000
		const val LOST_CONFIRM_WAIT_MILLIS = 60_000L
		const val COUNT_CHUNK_BYTES = 64 * 1024
	}
}

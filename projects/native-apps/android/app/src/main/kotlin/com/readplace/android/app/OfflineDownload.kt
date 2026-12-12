package com.readplace.android.app

import com.readplace.android.core.OfflineDownloadRun
import com.readplace.android.core.SirenAction
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations

data class OfflineDownloadProgress(val completed: Int, val total: Int) {
	fun label(translations: Translations): String =
		if (total == 0) {
			translations.text(TranslationKey.OFFLINE_DOWNLOAD_FINDING)
		} else {
			translations.text(TranslationKey.OFFLINE_DOWNLOAD_PROGRESS, completed.toString(), total.toString())
		}

	val fraction: Float
		get() = if (total == 0) 0f else completed.toFloat() / total
}

data class OfflineDownloadRequest(val startHref: String, val sessionAction: SirenAction?)

sealed interface OfflineDownloadStatus {
	fun label(translations: Translations): String
	val fraction: Float
	fun dismissLabel(translations: Translations): String
	val offersContinue: Boolean

	data class Running(val progress: OfflineDownloadProgress) : OfflineDownloadStatus {
		override fun label(translations: Translations): String = progress.label(translations)
		override val fraction: Float get() = progress.fraction
		override fun dismissLabel(translations: Translations): String = translations.text(TranslationKey.OFFLINE_DOWNLOAD_CANCEL)
		override val offersContinue: Boolean get() = false
	}

	data class Resumable(val run: OfflineDownloadRun) : OfflineDownloadStatus {
		override fun label(translations: Translations): String =
			translations.text(TranslationKey.OFFLINE_DOWNLOAD_RESUMABLE, run.completed.toString(), run.total.toString())
		override val fraction: Float get() = OfflineDownloadProgress(completed = run.completed, total = run.total).fraction
		override fun dismissLabel(translations: Translations): String = translations.text(TranslationKey.OFFLINE_DOWNLOAD_DISMISS)
		override val offersContinue: Boolean get() = true
	}
}

sealed interface OfflineDownloadOutcome {
	data object Downloaded : OfflineDownloadOutcome

	data class PartiallyDownloaded(val failed: Int, val notReady: Int, val total: Int) : OfflineDownloadOutcome

	companion object {
		fun of(failed: Int, notReady: Int, total: Int): OfflineDownloadOutcome =
			if (failed == 0 && notReady == 0) Downloaded else PartiallyDownloaded(failed = failed, notReady = notReady, total = total)
	}
}

fun OfflineDownloadOutcome.failureText(translations: Translations): String? =
	when (this) {
		OfflineDownloadOutcome.Downloaded -> null
		is OfflineDownloadOutcome.PartiallyDownloaded -> listOfNotNull(
			translations.text(TranslationKey.OFFLINE_DOWNLOAD_FAILED_COUNT, failed.toString(), total.toString()).takeIf { failed > 0 },
			notReadyText(notReady, translations).takeIf { notReady > 0 },
		).joinToString(". ")
	}

private fun notReadyText(count: Int, translations: Translations): String =
	if (count == 1) {
		translations.text(TranslationKey.OFFLINE_DOWNLOAD_NOT_READY_ONE)
	} else {
		translations.text(TranslationKey.OFFLINE_DOWNLOAD_NOT_READY_OTHER, count.toString())
	}

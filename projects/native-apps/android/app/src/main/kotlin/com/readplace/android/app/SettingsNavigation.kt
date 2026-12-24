package com.readplace.android.app

import com.readplace.android.app.ReaderNavigation.deepLinkDecision
import com.readplace.android.app.ReaderNavigation.isSameDocumentFragmentOf
import com.readplace.android.app.UploadRecoveryNavigation.isSameOriginAs
import com.readplace.android.core.AppConfig
import java.net.URI

object SettingsNavigation {
	fun decide(
		start: String,
		url: String,
		isMainFrame: Boolean,
		isLinkActivated: Boolean,
		currentUrl: String?,
	): ReaderNavigationDecision {
		if (url.substringBefore(':').equals(AppConfig.CALLBACK_SCHEME, ignoreCase = true)) {
			return parse(url)?.let { deepLinkDecision(it) } ?: ReaderNavigationDecision.Cancel
		}
		val asInTheReader = ReaderNavigation.decide(url = url, isLinkActivated = isLinkActivated, currentUrl = currentUrl)
		val target = parse(url)
		if (!isMainFrame || target == null || !target.isWebPage()) return asInTheReader
		val isOurOrigin = parse(start)?.let { target.isSameOriginAs(it) } == true
		val isInPageJump = currentUrl?.let { parse(it) }?.let { target.isSameDocumentFragmentOf(it) } == true
		return when {
			isInPageJump -> ReaderNavigationDecision.Allow
			isOurOrigin && target.carriesShellMarker() -> ReaderNavigationDecision.Allow
			isLinkActivated -> asInTheReader
			isOurOrigin -> ReaderNavigationDecision.Allow
			else -> ReaderNavigationDecision.Cancel
		}
	}

	private fun URI.isWebPage(): Boolean =
		scheme.equals("https", ignoreCase = true) || scheme.equals("http", ignoreCase = true)

	private fun URI.carriesShellMarker(): Boolean =
		"${AppConfig.APP_SHELL_QUERY_NAME}=${AppConfig.APP_SHELL_QUERY_VALUE}" in rawQuery.orEmpty().split('&')

	private fun parse(value: String): URI? = runCatching { URI(value) }.getOrNull()
}

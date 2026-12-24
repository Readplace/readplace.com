package com.readplace.android.app

import java.net.URI

object UploadRecoveryNavigation {
	fun decide(
		start: String,
		url: String,
		isMainFrame: Boolean,
		isLinkActivated: Boolean,
		currentUrl: String?,
	): ReaderNavigationDecision {
		val startUri = parse(start)
		val target = parse(url)
		if (!isMainFrame || startUri == null || target?.host == null || !target.isSameOriginAs(startUri)) {
			return ReaderNavigation.decide(url = url, isLinkActivated = isLinkActivated, currentUrl = currentUrl)
		}
		return if (target.isAtOrUnder(startUri)) ReaderNavigationDecision.Allow else ReaderNavigationDecision.Close
	}

	internal fun URI.isSameOriginAs(other: URI): Boolean =
		scheme.equals(other.scheme, ignoreCase = true) &&
			host.equals(other.host, ignoreCase = true) &&
			effectivePort() == other.effectivePort()

	private fun URI.effectivePort(): Int = when {
		port != -1 -> port
		scheme.equals("https", ignoreCase = true) -> 443
		scheme.equals("http", ignoreCase = true) -> 80
		else -> -1
	}

	private fun URI.isAtOrUnder(start: URI): Boolean {
		val base = start.rawPath.orEmpty().trimEnd('/')
		val path = rawPath.orEmpty()
		return path == base || path.startsWith("$base/")
	}

	private fun parse(value: String): URI? = runCatching { URI(value) }.getOrNull()
}

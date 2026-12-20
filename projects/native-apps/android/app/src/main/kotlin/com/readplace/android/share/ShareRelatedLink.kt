package com.readplace.android.share

import com.readplace.android.core.AppConfig
import com.readplace.android.core.Href
import com.readplace.android.core.SirenAction
import com.readplace.android.core.SirenLink
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** An authenticated sheet can only load a related page on the server it saved to. */
data class ShareRelatedLink(val title: String, val url: String, val session: SirenAction?) {
	companion object {
		fun first(links: List<SirenLink>, baseUrl: String, session: SirenAction?): ShareRelatedLink? {
			val origin = baseUrl.toHttpUrlOrNull() ?: return null
			fun local(href: String?): String? {
				if (href.isNullOrBlank() || href.startsWith("//")) return null
				val resolved = Href.resolve(href, baseUrl)?.toHttpUrlOrNull() ?: return null
				if (resolved.username.isNotEmpty() || resolved.password.isNotEmpty() ||
					resolved.scheme != origin.scheme || resolved.host != origin.host || resolved.port != origin.port
				) return null
				return resolved.toString()
			}
			if (session != null && local(session.href) == null) return null
			for (link in links) {
				if ("related" !in link.rel) continue
				val title = link.title?.trim()?.takeIf { it.isNotEmpty() } ?: continue
				val url = local(link.href) ?: continue
				return ShareRelatedLink(title, Href.appending(url, AppConfig.APP_SHELL_QUERY_NAME, AppConfig.APP_SHELL_QUERY_VALUE), session)
			}
			return null
		}
	}
}

package com.readplace.android.app

import com.readplace.android.core.Article
import com.readplace.android.core.ArticleSender
import com.readplace.android.core.CrawlEstimate
import com.readplace.android.core.SirenLink
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.math.abs

/**
 * The text a reading-list row renders for an article, derived once from the model
 * so the wording decisions stay pure and unit-tested while the Compose layout that
 * paints them is the untested OS boundary — the same split as `ReaderLoad`.
 */
data class ArticlePresentation(
	val title: String,
	/** `read-time · saved-at`, where the read time is the server's own label
	 * rendered verbatim. Each part is present only when it carries a value; null when
	 * none does, so the row omits the line rather than painting an empty one. */
	val metaText: String?,
	/** The excerpt, or null when the server sent none or an
	 * empty one. */
	val excerpt: String?,
	val isRead: Boolean,
	val statusLabel: String,
	/** The image to load for the thumbnail, or null when the article carries no
	 * loadable URL. */
	val thumbnailUrl: String?,
	val processingLabel: String?,
	val notice: String?,
	val offlineBadgeLabel: String?,
	val source: Source?,
	val via: Via?,
	val suggestion: String?,
	val recoveryLabel: String?,
	private val estimate: CrawlEstimate?,
	private val translations: Translations,
) {
	data class Source(val label: String, val originalUrl: String?, private val translations: Translations) {
		val actionLabel: String? get() = originalUrl?.let { translations.text(TranslationKey.ARTICLE_SOURCE_OPEN_IN_BROWSER, label) }
	}

	data class Via(val label: String, val sender: ArticleSender?, val emailLink: SirenLink?, private val translations: Translations) {
		val disclosureLabel: String? get() = sender?.let { translations.text(TranslationKey.ARTICLE_VIA_SENDER_DETAILS, label) }
		val openEmailLabel: String? get() = emailLink?.let { translations.text(TranslationKey.ARTICLE_VIA_OPEN_EMAIL) }
	}

	fun estimateText(receivedAt: Instant?, now: Instant): String? {
		if (receivedAt == null) return null
		val elapsed = maxOf(0L, Duration.between(receivedAt, now).seconds)
		return when (estimate) {
			null -> null
			is CrawlEstimate.Quiet ->
				if (elapsed < estimate.revealInSeconds) null else remainingWording(estimate.seconds - elapsed)
			is CrawlEstimate.Counting -> remainingWording(estimate.seconds - elapsed)
			CrawlEstimate.AlmostThere -> translations.text(TranslationKey.ARTICLE_ESTIMATE_ALMOST_THERE)
		}
	}

	private fun remainingWording(seconds: Long): String =
		if (seconds > 0) {
			translations.text(TranslationKey.ARTICLE_ESTIMATE_SECONDS_LEFT, seconds.toString())
		} else {
			translations.text(TranslationKey.ARTICLE_ESTIMATE_ALMOST_THERE)
		}

	companion object {
		fun of(article: Article, clock: Clock, isAvailableOffline: Boolean, isListStored: Boolean, translations: Translations): ArticlePresentation = ArticlePresentation(
			title = article.title,
			metaText = if (article.processing != null) article.kindLabel?.takeIf { it.isNotBlank() } else metaText(article, clock, translations),
			excerpt = article.excerpt?.takeIf { it.isNotBlank() },
			isRead = article.isRead,
			statusLabel = translations.text(
				if (article.isRead) TranslationKey.ARTICLE_STATUS_READ else TranslationKey.ARTICLE_STATUS_UNREAD,
			),
			thumbnailUrl = article.imageUrl?.takeIf { isWebUrl(it) },
			processingLabel = article.processing?.label,
			notice = article.notice,
			offlineBadgeLabel = if (isAvailableOffline) translations.text(TranslationKey.ARTICLE_SAVED_OFFLINE) else null,
			source = if (article.processing != null) null else source(article, isListStored, translations),
			via = if (article.processing != null) {
				null
			} else {
				article.via?.let {
					Via(label = it.label, sender = it.sender, emailLink = if (isListStored) null else article.sourceEmailLink, translations = translations)
				}
			},
			suggestion = article.suggestion,
			recoveryLabel = if (article.uploadAgainLink != null) translations.text(TranslationKey.ARTICLE_UPLOAD_AGAIN) else null,
			estimate = article.processing?.estimate,
			translations = translations,
		)

		private fun source(article: Article, isListStored: Boolean, translations: Translations): Source? {
			val label = article.siteName?.trim()?.takeIf { it.isNotEmpty() } ?: return null
			return Source(label = label, originalUrl = if (isListStored) null else article.originalUrl, translations = translations)
		}

		private fun metaText(article: Article, clock: Clock, translations: Translations): String? {
			val parts = mutableListOf<String>()
			(article.kindLabel ?: article.readTimeLabel)?.takeIf { it.isNotBlank() }?.let { parts.add(it) }
			article.savedAt?.let { parts.add(RelativeTime.wording(it, clock, translations)) }
			return if (parts.isEmpty()) null else parts.joinToString(" · ")
		}

		/** A loadable image is any http(s) reference, handed to the loader as the
		 * server sent it: the image loader percent-encodes a space or bracket the way
		 * Foundation's `URL` does, so a URL that is odd but reachable still loads
		 * rather than falling to the placeholder. */
		private fun isWebUrl(raw: String): Boolean =
			raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true)
	}
}

/**
 * The row's saved-at wording, in the abbreviated style the iOS row gets from
 * `RelativeDateTimeFormatter` with `.abbreviated` units (`3h ago`, `1mo ago`,
 * `in 2d`) so both clients read alike. The unit is the largest one with a whole
 * count between the clock's instant and the date, measured on the calendar in the
 * clock's zone: a month is a calendar month, not thirty days, and a count of zero
 * reads as the future form.
 */
private object RelativeTime {
	fun wording(date: Instant, clock: Clock, translations: Translations): String {
		val from = clock.instant().atZone(clock.zone)
		val to = date.atZone(clock.zone)
		for (unit in RelativeUnit.entries) {
			val count = unit.chrono.between(from, to)
			if (count != 0L) return phrase(count, unit, translations)
		}
		return phrase(0L, RelativeUnit.SECONDS, translations)
	}

	private fun phrase(count: Long, unit: RelativeUnit, translations: Translations): String {
		val magnitude = abs(count).toString()
		return translations.text(if (count < 0L) unit.past else unit.future, magnitude)
	}
}

/** Largest first: the wording picks the first unit with a whole count. */
private enum class RelativeUnit(val chrono: ChronoUnit, val past: TranslationKey, val future: TranslationKey) {
	YEARS(ChronoUnit.YEARS, TranslationKey.RELATIVE_TIME_PAST_YEARS, TranslationKey.RELATIVE_TIME_FUTURE_YEARS),
	MONTHS(ChronoUnit.MONTHS, TranslationKey.RELATIVE_TIME_PAST_MONTHS, TranslationKey.RELATIVE_TIME_FUTURE_MONTHS),
	WEEKS(ChronoUnit.WEEKS, TranslationKey.RELATIVE_TIME_PAST_WEEKS, TranslationKey.RELATIVE_TIME_FUTURE_WEEKS),
	DAYS(ChronoUnit.DAYS, TranslationKey.RELATIVE_TIME_PAST_DAYS, TranslationKey.RELATIVE_TIME_FUTURE_DAYS),
	HOURS(ChronoUnit.HOURS, TranslationKey.RELATIVE_TIME_PAST_HOURS, TranslationKey.RELATIVE_TIME_FUTURE_HOURS),
	MINUTES(ChronoUnit.MINUTES, TranslationKey.RELATIVE_TIME_PAST_MINUTES, TranslationKey.RELATIVE_TIME_FUTURE_MINUTES),
	SECONDS(ChronoUnit.SECONDS, TranslationKey.RELATIVE_TIME_PAST_SECONDS, TranslationKey.RELATIVE_TIME_FUTURE_SECONDS),
}

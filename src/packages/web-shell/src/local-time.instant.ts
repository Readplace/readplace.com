import { DEFAULT_LOCALE, formatTagOf, isSpellingVariant, type SupportedLocale } from "@packages/translations/locale";

/**
 * Pure, browser-and-node-safe instant formatting shared by the SSR view-models
 * and the client-side enhancer. The server renders a UTC-labelled
 * baseline so the value is unambiguous without JavaScript; the client re-runs
 * the same formatter with the browser's resolved zone to localise it.
 */

export type LocalTimeMode = "datetime" | "date" | "time" | "relative";

/** The view-model → template contract for a single stored instant. The template
 * renders one uniform `<time datetime="{{iso}}" data-local-time="{{mode}}">` */
export interface LocalTime {
	iso: string;
	label: string;
	mode: LocalTimeMode;
}

export type LocalTimeStyle = "datetime" | "date" | "time";

export const SERVER_TIME_ZONE = "UTC";

/** Explicit component options rather than dateStyle/timeStyle, which cannot be
 * combined with timeZoneName. hour12:false yields a 24-hour clock (09:00, not
 * 9:00 am); timeZoneName:"short" yields the abbreviation (UTC, EDT) and
 * auto-falls back to a GMT offset (GMT+5:30) for zones without one. */
const DATETIME_OPTIONS: Intl.DateTimeFormatOptions = {
	day: "numeric",
	month: "short",
	year: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	hour12: false,
	timeZoneName: "short",
};

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
	day: "numeric",
	month: "short",
	year: "numeric",
};

const TIME_OPTIONS: Intl.DateTimeFormatOptions = {
	hour: "2-digit",
	minute: "2-digit",
	hour12: true,
};

export function formatLocalInstant(input: {
	iso: string;
	style: LocalTimeStyle;
	timeZone: string;
	locale: SupportedLocale;
}): string {
	if (input.style === "time") {
		const parts = new Intl.DateTimeFormat(formatTagOf(input.locale), {
			...TIME_OPTIONS,
			timeZone: input.timeZone,
		}).formatToParts(new Date(input.iso));
		const value = new Map(parts.map((part) => [part.type, part.value] as const));
		return `${value.get("hour")}:${value.get("minute")} ${value.get("dayPeriod")}`;
	}
	const base = input.style === "datetime" ? DATETIME_OPTIONS : DATE_OPTIONS;
	return new Date(input.iso).toLocaleString(formatTagOf(input.locale), { ...base, timeZone: input.timeZone });
}

export function toAbsoluteDateTime(input: { iso: string; locale: SupportedLocale }): LocalTime {
	return {
		iso: input.iso,
		label: formatLocalInstant({
			iso: input.iso,
			style: "datetime",
			timeZone: SERVER_TIME_ZONE,
			locale: input.locale,
		}),
		mode: "datetime",
	};
}

export function toAbsoluteDate(input: { iso: string; locale: SupportedLocale }): LocalTime {
	return {
		iso: input.iso,
		label: formatLocalInstant({
			iso: input.iso,
			style: "date",
			timeZone: SERVER_TIME_ZONE,
			locale: input.locale,
		}),
		mode: "date",
	};
}

export function toAbsoluteTime(input: { iso: string; locale: SupportedLocale }): LocalTime {
	return {
		iso: input.iso,
		label: formatLocalInstant({
			iso: input.iso,
			style: "time",
			timeZone: SERVER_TIME_ZONE,
			locale: input.locale,
		}),
		mode: "time",
	};
}

export interface CalendarDate {
	date: string;
	label: string;
}

export function toCalendarDate(input: { date: string; locale: SupportedLocale }): CalendarDate {
	return {
		date: input.date,
		label: formatLocalInstant({
			iso: `${input.date}T00:00:00Z`,
			style: "date",
			timeZone: SERVER_TIME_ZONE,
			locale: input.locale,
		}),
	};
}

export const ONE_MINUTE_MS = 60_000;
export const ONE_HOUR_MS = 3_600_000;
export const ONE_DAY_MS = 86_400_000;
const RELATIVE_DAYS_CUTOFF = 30;

export function relativeLabel(input: {
	tag: string;
	ago: number;
	unit: "second" | "minute" | "hour" | "day";
}): string {
	const { tag, ago, unit } = input;
	if (unit === "second") {
		if (tag.startsWith(DEFAULT_LOCALE)) return "just now";
		return new Intl.RelativeTimeFormat(tag, { style: "narrow", numeric: "auto" }).format(0, unit);
	}
	return new Intl.RelativeTimeFormat(tag, { style: "narrow", numeric: "always" }).format(-ago, unit);
}

/** Recent instants render as a timezone-neutral relative string ("5m ago");
 * once past the cutoff they fall back to an absolute calendar date so the row
 * still reads sensibly. Consolidates the relative-time logic that was
 * duplicated across the inbox list and the queue. */
export function toRelativeOrDate(input: { iso: string; now: Date; locale: SupportedLocale }): LocalTime {
	const { iso, now, locale } = input;
	const diffMs = now.getTime() - new Date(iso).getTime();
	const diffMinutes = Math.floor(diffMs / ONE_MINUTE_MS);
	const diffHours = Math.floor(diffMs / ONE_HOUR_MS);
	const diffDays = Math.floor(diffMs / ONE_DAY_MS);

	const spoken = isSpellingVariant(locale) ? DEFAULT_LOCALE : locale;
	const tag = formatTagOf(spoken);

	if (diffMinutes < 1) return { iso, label: relativeLabel({ tag, ago: 0, unit: "second" }), mode: "relative" };
	if (diffMinutes < 60)
		return { iso, label: relativeLabel({ tag, ago: diffMinutes, unit: "minute" }), mode: "relative" };
	if (diffHours < 24) return { iso, label: relativeLabel({ tag, ago: diffHours, unit: "hour" }), mode: "relative" };
	if (diffDays < RELATIVE_DAYS_CUTOFF)
		return { iso, label: relativeLabel({ tag, ago: diffDays, unit: "day" }), mode: "relative" };
	return toAbsoluteDate({ iso, locale });
}

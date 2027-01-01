import {
	formatLocalInstant,
	toAbsoluteDate,
	toAbsoluteDateTime,
	toAbsoluteTime,
	toCalendarDate,
	toRelativeOrDate,
	toRelativePhrase,
} from "./local-time.format";
import { relativeLabel } from "./local-time.instant";

const ISO = "2026-06-24T09:00:00.000Z";

describe("formatLocalInstant", () => {
	it("renders a UTC datetime with a 24-hour clock and the zone abbreviation", () => {
		expect(formatLocalInstant({ iso: ISO, style: "datetime", timeZone: "UTC", locale: "en-US" })).toBe(
			"Jun 24, 2026, 09:00 UTC",
		);
	});

	it("localises the datetime into the given zone, shifting the clock and the abbreviation", () => {
		expect(
			formatLocalInstant({ iso: ISO, style: "datetime", timeZone: "Australia/Sydney", locale: "en-US" }),
		).toBe("Jun 24, 2026, 19:00 GMT+10");
		expect(
			formatLocalInstant({ iso: ISO, style: "datetime", timeZone: "America/New_York", locale: "en-US" }),
		).toBe("Jun 24, 2026, 05:00 EDT");
	});

	it("falls back to a GMT offset for a zone without an abbreviation", () => {
		expect(
			formatLocalInstant({ iso: ISO, style: "datetime", timeZone: "Asia/Kolkata", locale: "en-US" }),
		).toBe("Jun 24, 2026, 14:30 GMT+5:30");
	});

	it("renders a bare calendar date with no zone suffix", () => {
		expect(formatLocalInstant({ iso: ISO, style: "date", timeZone: "UTC", locale: "en-US" })).toBe(
			"Jun 24, 2026",
		);
	});

	it("renders a time of day on a 12-hour clock with a padded hour and no zone suffix", () => {
		expect(
			formatLocalInstant({ iso: "2026-03-26T14:32:00.000Z", style: "time", timeZone: "UTC", locale: "en-US" }),
		).toBe("02:32 PM");
	});

	it("localises the time of day into the given zone", () => {
		expect(
			formatLocalInstant({ iso: "2026-03-26T14:32:00.000Z", style: "time", timeZone: "America/New_York", locale: "en-US" }),
		).toBe("10:32 AM");
	});
});

describe("toAbsoluteDateTime", () => {
	it("carries the iso, datetime mode, and UTC baseline label", () => {
		expect(toAbsoluteDateTime({ iso: ISO, locale: "en-US" })).toEqual({
			iso: ISO,
			label: "Jun 24, 2026, 09:00 UTC",
			mode: "datetime",
		});
	});
});

describe("toAbsoluteTime", () => {
	it("carries the iso, time mode, and UTC baseline label with a zero-padded morning hour", () => {
		expect(toAbsoluteTime({ iso: "2026-07-10T09:14:00.000Z", locale: "en-US" })).toEqual({
			iso: "2026-07-10T09:14:00.000Z",
			label: "09:14 AM",
			mode: "time",
		});
	});

	it("reads an evening instant on the 12-hour clock", () => {
		expect(toAbsoluteTime({ iso: "2026-06-28T22:01:00.000Z", locale: "en-US" })).toEqual({
			iso: "2026-06-28T22:01:00.000Z",
			label: "10:01 PM",
			mode: "time",
		});
	});

	it("reads the first hour of the day as twelve", () => {
		expect(toAbsoluteTime({ iso: "2026-07-10T00:05:00.000Z", locale: "en-US" })).toEqual({
			iso: "2026-07-10T00:05:00.000Z",
			label: "12:05 AM",
			mode: "time",
		});
	});

	it("separates the clock from the day period with a plain space, not the U+202F that ICU emits", () => {
		const { label } = toAbsoluteTime({ iso: "2026-07-10T09:14:00.000Z", locale: "en-US" });

		expect(label.split(" ")).toEqual(["09:14", "AM"]);
		expect(label.includes("\u202f")).toBe(false);
	});
});

describe("toAbsoluteDate", () => {
	it("carries the iso, date mode, and UTC baseline label", () => {
		expect(toAbsoluteDate({ iso: ISO, locale: "en-US" })).toEqual({
			iso: ISO,
			label: "Jun 24, 2026",
			mode: "date",
		});
	});
});

describe("toRelativeOrDate", () => {
	const now = new Date("2026-06-24T12:00:00.000Z");
	const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

	it("reports 'just now' under a minute", () => {
		expect(toRelativeOrDate({ iso: ago(30_000), now, locale: "en-US" })).toEqual({
			iso: ago(30_000),
			label: "just now",
			mode: "relative",
		});
	});

	it("reports minutes under an hour", () => {
		expect(toRelativeOrDate({ iso: ago(5 * 60_000), now, locale: "en-US" }).label).toBe("5m ago");
	});

	it("reports hours under a day", () => {
		expect(toRelativeOrDate({ iso: ago(3 * 3_600_000), now, locale: "en-US" }).label).toBe("3h ago");
	});

	it("reports days under the 30-day cutoff", () => {
		expect(toRelativeOrDate({ iso: ago(2 * 86_400_000), now, locale: "en-US" }).label).toBe("2d ago");
	});

	it("falls back to an absolute UTC date past the cutoff", () => {
		const iso = ago(60 * 86_400_000);
		expect(toRelativeOrDate({ iso, now, locale: "en-US" })).toEqual({
			iso,
			label: "Apr 25, 2026",
			mode: "date",
		});
	});
});

describe("toRelativeOrDate in en-AU", () => {
	const now = new Date("2026-06-24T12:00:00.000Z");

	it.each([
		{ ms: 30_000, label: "just now" },
		{ ms: 5 * 60_000, label: "5m ago" },
		{ ms: 3 * 3_600_000, label: "3h ago" },
		{ ms: 2 * 86_400_000, label: "2d ago" },
	])("says $label as en-US does", ({ ms, label }) => {
		const iso = new Date(now.getTime() - ms).toISOString();
		expect(toRelativeOrDate({ iso, now, locale: "en-AU" }).label).toBe(label);
	});
});

describe("relativeLabel", () => {
	it("words the present and the recent past as the language does", () => {
		expect(relativeLabel({ tag: "ja", ago: 0, unit: "second" })).toBe("今");
		expect(relativeLabel({ tag: "ja", ago: 5, unit: "minute" })).toBe("5分前");
	});
});

describe("toRelativePhrase", () => {
	const now = new Date("2026-06-24T12:00:00.000Z");
	const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
	const MINUTE = 60_000;
	const HOUR = 3_600_000;
	const DAY = 86_400_000;

	it("reports 'just now' under a minute", () => {
		expect(toRelativePhrase({ iso: ago(30_000), now })).toEqual({
			iso: ago(30_000),
			label: "just now",
			mode: "relative",
		});
	});

	it("spells minutes out in full, singular and plural", () => {
		expect(toRelativePhrase({ iso: ago(MINUTE), now }).label).toBe("1 minute ago");
		expect(toRelativePhrase({ iso: ago(5 * MINUTE), now }).label).toBe("5 minutes ago");
	});

	it("spells hours out in full, singular and plural", () => {
		expect(toRelativePhrase({ iso: ago(HOUR), now }).label).toBe("1 hour ago");
		expect(toRelativePhrase({ iso: ago(3 * HOUR), now }).label).toBe("3 hours ago");
	});

	it("counts days until a full week has passed", () => {
		expect(toRelativePhrase({ iso: ago(DAY), now }).label).toBe("1 day ago");
		expect(toRelativePhrase({ iso: ago(6 * DAY), now }).label).toBe("6 days ago");
	});

	it("counts weeks from the seventh day until a month has passed", () => {
		expect(toRelativePhrase({ iso: ago(7 * DAY), now }).label).toBe("1 week ago");
		expect(toRelativePhrase({ iso: ago(14 * DAY), now }).label).toBe("2 weeks ago");
		expect(toRelativePhrase({ iso: ago(29 * DAY), now }).label).toBe("4 weeks ago");
	});

	it("counts thirty-day months from the thirtieth day until a year has passed", () => {
		expect(toRelativePhrase({ iso: ago(30 * DAY), now }).label).toBe("1 month ago");
		expect(toRelativePhrase({ iso: ago(60 * DAY), now }).label).toBe("2 months ago");
		expect(toRelativePhrase({ iso: ago(359 * DAY), now }).label).toBe("11 months ago");
	});

	it("counts years once twelve thirty-day months have passed", () => {
		expect(toRelativePhrase({ iso: ago(360 * DAY), now }).label).toBe("1 year ago");
		expect(toRelativePhrase({ iso: ago(725 * DAY), now }).label).toBe("2 years ago");
	});

	it("stays relative where toRelativeOrDate would fall back to a date, so the hover title still resolves", () => {
		const iso = ago(60 * DAY);
		expect(toRelativePhrase({ iso, now })).toEqual({
			iso,
			label: "2 months ago",
			mode: "relative",
		});
	});
});

describe("toCalendarDate", () => {
	it("labels a calendar date as the day it names, keeping the date itself", () => {
		expect(toCalendarDate({ date: "2025-10-08", locale: "en-US" })).toEqual({ date: "2025-10-08", label: "Oct 8, 2025" });
	});

	it("keeps the first day of a year in that year", () => {
		expect(toCalendarDate({ date: "2025-01-01", locale: "en-US" }).label).toBe("Jan 1, 2025");
	});
});

describe("formatting in en-AU", () => {
	it("puts the day before the month in a datetime", () => {
		expect(formatLocalInstant({ iso: ISO, style: "datetime", timeZone: "Australia/Sydney", locale: "en-AU" })).toBe(
			"24 June 2026, 19:00 AEST",
		);
	});

	it("puts the day before the month in an absolute date", () => {
		expect(toAbsoluteDate({ iso: ISO, locale: "en-AU" })).toEqual({ iso: ISO, label: "24 June 2026", mode: "date" });
	});

	it("labels a datetime in UTC with the day first", () => {
		expect(toAbsoluteDateTime({ iso: ISO, locale: "en-AU" }).label).toBe("24 June 2026, 09:00 UTC");
	});

	it("writes the day period in lower case on the 12-hour clock", () => {
		expect(toAbsoluteTime({ iso: "2026-03-26T14:32:00.000Z", locale: "en-AU" }).label).toBe("02:32 pm");
	});

	it("labels a calendar date with the day first", () => {
		expect(toCalendarDate({ date: "2025-10-08", locale: "en-AU" }).label).toBe("8 Oct 2025");
	});

	it("falls back to a day-first date past the relative cutoff", () => {
		const now = new Date("2026-07-30T09:00:00.000Z");
		expect(toRelativeOrDate({ iso: ISO, now, locale: "en-AU" }).label).toBe("24 June 2026");
	});
});

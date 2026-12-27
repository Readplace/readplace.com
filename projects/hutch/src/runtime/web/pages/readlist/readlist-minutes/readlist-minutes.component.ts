import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "@packages/domain/readlist";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { render, toRelativeOrDate, withInternalTracking } from "@packages/web-shell";
import { buildReadlistUrl, type ReadlistUrlState } from "../readlist.url";
import { MINUTES_TO_SPARE, type MinutesToSpare } from "./longest-within";
import type { MinutesToSpareArticle } from "./readlist-minutes.load";

const TEMPLATE = readFileSync(join(__dirname, "readlist-minutes.template.html"), "utf-8");

const { t, tPlural } = readerTranslator(hutchReadlist);

const SOURCE = "queue-minutes";

function headingOf(answer: { limit: MinutesToSpare; articles: readonly MinutesToSpareArticle[] }): string {
	const { limit, articles } = answer;
	if (articles.length === 0) return t("readlistMinutes.none.heading", { limit });
	return tPlural("readlistMinutes.heading", { count: articles.length, limit });
}

export function renderReadlistMinutes(input: {
	state: ReadlistUrlState;
	answer: { limit: MinutesToSpare; articles: readonly MinutesToSpareArticle[] } | undefined;
	now: Date;
	readerPathForReadlist: (articleId: string, readlist?: ReadlistSlug) => string;
}): string {
	const { state, answer, now } = input;
	const openReadlist = state.readlist === DEFAULT_READLIST_SLUG ? undefined : state.readlist;
	return render(TEMPLATE, {
		options: MINUTES_TO_SPARE.map((limit) => ({
			limit,
			label: t("readlistMinutes.option", { limit }),
			href: withInternalTracking(buildReadlistUrl(state, [["minutes", String(limit)]]), {
				source: SOURCE,
				content: `minutes-${limit}`,
			}),
			pressed: limit === answer?.limit,
		})),
		answer: answer && {
			heading: headingOf(answer),
			closeHref: withInternalTracking(buildReadlistUrl(state), { source: SOURCE, content: "close" }),
			rows: answer.articles.map(({ id, article, minutes, savedAt, time }) => ({
				id: id.value,
				href: withInternalTracking(input.readerPathForReadlist(id.value, openReadlist), {
					source: SOURCE,
					content: "open-article",
				}),
				title: article.metadata.title,
				siteName: article.metadata.siteName,
				reasonLead: t("readlistMinutes.reason.lead", { minutes, limit: answer.limit }),
				saved: toRelativeOrDate({ iso: savedAt.toISOString(), now, locale: currentReaderLocale() }),
				timeLabel: time.label,
			})),
		},
	});
}

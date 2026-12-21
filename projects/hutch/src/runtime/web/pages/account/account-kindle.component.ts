import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { KindleAddress } from "@packages/domain/user";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchAccount } from "@packages/translations/hutch-account";
import { type AlertContent, type AppSurface, render, renderAlert, withInternalTracking, withSurface } from "@packages/web-shell";
import { SEND_EPUB_FROM_ADDRESS } from "../../shared/epub/send-article-epub";
import { ACCOUNT_KINDLE_REMOVE_URL, ACCOUNT_KINDLE_SECTION_ID, ACCOUNT_KINDLE_URL } from "./account.url";

const TEMPLATE = readFileSync(join(__dirname, "account-kindle.template.html"), "utf-8");

const { t } = readerTranslator(hutchAccount);

const AMAZON_MANAGE_CONTENT_HREF = "https://www.amazon.com/mycd";

const AMAZON_APPROVED_LIST_HELP_HREF = "https://www.amazon.com/gp/help/customer/display.html?nodeId=GX9XLEVV8G4DB28H";

const ACCOUNT_KINDLE_QUERY = "kindle";

const KINDLE_NOTICES = ["saved", "removed", "invalid"] as const;

type KindleNotice = (typeof KINDLE_NOTICES)[number];

const KindleQuerySchema = z.looseObject({
	[ACCOUNT_KINDLE_QUERY]: z.enum(KINDLE_NOTICES).optional().catch(undefined),
});

export function kindleNoticeOf(query: unknown): KindleNotice | undefined {
	return KindleQuerySchema.parse(query)[ACCOUNT_KINDLE_QUERY];
}

export function accountKindleUrl(input: { accountUrl: string; notice: KindleNotice }): string {
	const url = new URL(input.accountUrl, "https://account-url.invalid");
	url.searchParams.set(ACCOUNT_KINDLE_QUERY, input.notice);
	return `${url.pathname}${url.search}#${ACCOUNT_KINDLE_SECTION_ID}`;
}

function noticeAlert(notice: KindleNotice): AlertContent | undefined {
	const alerts: Record<KindleNotice, AlertContent | undefined> = {
		saved: { variant: "success", message: { text: t("accountKindle.address.saved") } },
		removed: { variant: "success", message: { text: t("accountKindle.address.removed") } },
		invalid: undefined,
	};
	return alerts[notice];
}

export function renderKindleSection(input: { kindleAddress: KindleAddress | undefined; notice: KindleNotice | undefined; surface: AppSurface }): string {
	return render(TEMPLATE, {
		sectionId: ACCOUNT_KINDLE_SECTION_ID,
		storedAddress: input.kindleAddress,
		invalid: input.notice === "invalid",
		alertHtml: renderAlert({
			key: "kindle-address",
			content: input.notice === undefined ? undefined : noticeAlert(input.notice),
		}),
		setAction: withSurface(withInternalTracking(ACCOUNT_KINDLE_URL, { source: "account-kindle", content: "save-address" }), input.surface),
		removeAction: withSurface(withInternalTracking(ACCOUNT_KINDLE_REMOVE_URL, { source: "account-kindle", content: "remove-address" }), input.surface),
		sender: SEND_EPUB_FROM_ADDRESS,
		manageContentHref: AMAZON_MANAGE_CONTENT_HREF,
		helpHref: AMAZON_APPROVED_LIST_HELP_HREF,
	});
}

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import type { UnsubscribeSource } from "@packages/web-analytics";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

import {
	queueDigestEmailSubject,
	QUEUE_DIGEST_UNSUBSCRIBE_PATH,
	unsubscribeLabel,
} from "../../queue-digest-email";
import { QUEUE_DIGEST_UNSUBSCRIBE_STYLES } from "./queue-digest-unsubscribe.styles";

const { t } = readerTranslator(hutchEmails);

const QUEUE_DIGEST_UNSUBSCRIBE_TEMPLATE = readFileSync(
	join(__dirname, "queue-digest-unsubscribe.template.html"),
	"utf-8",
);

export type UnsubscribedEmail = { kind: UnsubscribeSource } | Record<never, never>;

export type QueueDigestUnsubscribeState =
	| { kind: "confirm"; token: string; email: UnsubscribedEmail }
	| { kind: "done" }
	| { kind: "invalid" };

type QueueDigestUnsubscribeKind = QueueDigestUnsubscribeState["kind"];

function queueDigestUnsubscribeContent(kind: QueueDigestUnsubscribeKind): { title: string; body: string; statusCode: number } {
	const content: Record<QueueDigestUnsubscribeKind, { title: string; body: string; statusCode: number }> = {
		confirm: {
			title: t("queueDigestUnsubscribe.confirm.title", { label: unsubscribeLabel() }),
			body: `${t("queueDigestUnsubscribe.confirm.body", { subject: queueDigestEmailSubject() })} ${t("queueDigestUnsubscribe.otherEmailsContinue")}`,
			statusCode: 200,
		},
		done: {
			title: t("queueDigestUnsubscribe.done.title"),
			body: `${t("queueDigestUnsubscribe.done.body", { subject: queueDigestEmailSubject() })} ${t("queueDigestUnsubscribe.otherEmailsContinue")}`,
			statusCode: 200,
		},
		invalid: {
			title: t("queueDigestUnsubscribe.invalid.title"),
			body: t("queueDigestUnsubscribe.invalid.body", { label: unsubscribeLabel() }),
			statusCode: 400,
		},
	};
	return content[kind];
}

interface ConfirmForm {
	action: string;
	label: string;
}

function confirmFormsFor(state: QueueDigestUnsubscribeState): ConfirmForm[] {
	if (state.kind !== "confirm") return [];
	return [
		{
			action: withInternalTracking(
				`${QUEUE_DIGEST_UNSUBSCRIBE_PATH}?${new URLSearchParams({ t: state.token, ...state.email }).toString()}`,
				{ source: "queue-digest-unsubscribe", content: "confirm" },
			),
			label: unsubscribeLabel(),
		},
	];
}

export function QueueDigestUnsubscribePage(state: QueueDigestUnsubscribeState): PageBody {
	const content = queueDigestUnsubscribeContent(state.kind);
	return {
		seo: {
			title: t("queueDigestUnsubscribe.seoTitle", { title: content.title }),
			description: content.body,
			canonicalUrl: QUEUE_DIGEST_UNSUBSCRIBE_PATH,
			robots: "noindex, nofollow",
		},
		styles: QUEUE_DIGEST_UNSUBSCRIBE_STYLES,
		bodyClass: "page-queue-digest-unsubscribe",
		statusCode: content.statusCode,
		content: {
			html: render(QUEUE_DIGEST_UNSUBSCRIBE_TEMPLATE, {
				state: state.kind,
				title: content.title,
				body: content.body,
				forms: confirmFormsFor(state),
			}),
		},
	};
}

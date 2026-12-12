import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import type { UnsubscribeSource } from "@packages/web-analytics";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";

import {
	QUEUE_DIGEST_EMAIL_SUBJECT,
	QUEUE_DIGEST_UNSUBSCRIBE_PATH,
	UNSUBSCRIBE_LABEL,
} from "../../queue-digest-email";
import { QUEUE_DIGEST_UNSUBSCRIBE_STYLES } from "./queue-digest-unsubscribe.styles";

const { t } = translator(hutchEmails, DEFAULT_LOCALE);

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

const OTHER_EMAILS_CONTINUE = t("queueDigestUnsubscribe.otherEmailsContinue");

const QUEUE_DIGEST_UNSUBSCRIBE_CONTENT: Record<
	QueueDigestUnsubscribeKind,
	{ title: string; body: string; statusCode: number }
> = {
	confirm: {
		title: t("queueDigestUnsubscribe.confirm.title", { label: UNSUBSCRIBE_LABEL }),
		body: `${t("queueDigestUnsubscribe.confirm.body", { subject: QUEUE_DIGEST_EMAIL_SUBJECT })} ${OTHER_EMAILS_CONTINUE}`,
		statusCode: 200,
	},
	done: {
		title: t("queueDigestUnsubscribe.done.title"),
		body: `${t("queueDigestUnsubscribe.done.body", { subject: QUEUE_DIGEST_EMAIL_SUBJECT })} ${OTHER_EMAILS_CONTINUE}`,
		statusCode: 200,
	},
	invalid: {
		title: t("queueDigestUnsubscribe.invalid.title"),
		body: t("queueDigestUnsubscribe.invalid.body", { label: UNSUBSCRIBE_LABEL }),
		statusCode: 400,
	},
};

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
			label: UNSUBSCRIBE_LABEL,
		},
	];
}

export function QueueDigestUnsubscribePage(state: QueueDigestUnsubscribeState): PageBody {
	const content = QUEUE_DIGEST_UNSUBSCRIBE_CONTENT[state.kind];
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

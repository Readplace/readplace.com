import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchAuth } from "@packages/translations/hutch-auth";
import { render, renderAlert } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import { AUTH_STYLES } from "../auth/auth.styles";
import { CONSENT_DISCLOSURE_VERSION, consentCopyFor } from "./consent-copy";
import { OAUTH_AUTHORIZE_STYLES } from "./oauth-authorize.styles";
import { obsidianHandoffHref, type ObsidianHandoff } from "./obsidian-handoff";

const { t } = translator(hutchAuth, DEFAULT_LOCALE);

const OAUTH_AUTHORIZE_TEMPLATE = readFileSync(join(__dirname, "oauth-authorize.template.html"), "utf-8");
const OAUTH_CALLBACK_TEMPLATE = readFileSync(join(__dirname, "oauth-callback.template.html"), "utf-8");
const OAUTH_OBSIDIAN_HANDOFF_TEMPLATE = readFileSync(join(__dirname, "oauth-obsidian-handoff.template.html"), "utf-8");

interface AuthorizePageParams {
	clientName: string;
	clientId: string;
	redirectUri: string;
	redirectHost: string;
	codeChallenge: string;
	state?: string;
	userEmail?: string;
	screenHint?: "login" | "signup";
}

const ACCOUNT_STATE_CLASS = {
	known: "oauth-authorize__account--visible",
	unknown: "oauth-authorize__account--hidden",
} as const;

const OAUTH_CALLBACK_STYLES = `${AUTH_STYLES}
.oauth-callback__text {
	font-size: 0.875rem;
	color: var(--muted-foreground);
	text-align: center;
	text-wrap: pretty;
}
`;

const OAUTH_OBSIDIAN_HANDOFF_STYLES = `${OAUTH_CALLBACK_STYLES}
.oauth-obsidian__return {
	width: 100%;
	margin-top: 16px;
}
`;

interface ObsidianHandoffView {
	heading: string;
	body: string;
	returnLinks: { href: string; variantClass: string }[];
	statusCode: number;
}

function obsidianHandoffView(handoff: ObsidianHandoff): ObsidianHandoffView {
	if (handoff.kind === "invalid") {
		return {
			heading: t("oauthObsidian.invalid.heading"),
			body: t("oauthObsidian.invalid.body"),
			returnLinks: [],
			statusCode: 400,
		};
	}
	if (handoff.kind === "error") {
		return {
			heading: t("oauthObsidian.cancelled.heading"),
			body: t("oauthObsidian.cancelled.body"),
			returnLinks: [{ href: obsidianHandoffHref(handoff), variantClass: "btn--secondary" }],
			statusCode: 200,
		};
	}
	return {
		heading: t("oauthObsidian.approved.heading"),
		body: t("oauthObsidian.approved.body"),
		returnLinks: [{ href: obsidianHandoffHref(handoff), variantClass: "btn--primary" }],
		statusCode: 200,
	};
}

export function OAuthAuthorizePage(params: AuthorizePageParams): PageBody {
	const copy = consentCopyFor(params);
	const content = render(OAUTH_AUTHORIZE_TEMPLATE, {
		...params,
		heading: copy.heading,
		body: copy.body,
		disclosureVersion: CONSENT_DISCLOSURE_VERSION,
		noticeHtml: renderAlert({ key: "consent-notice", content: copy.notice }),
		accountStateClass: ACCOUNT_STATE_CLASS[params.userEmail === undefined ? "unknown" : "known"],
	});

	return {
		seo: {
			title: t("oauthConsent.seo.title", { heading: copy.heading }),
			description: t("oauthConsent.seo.description", { clientName: params.clientName }),
			canonicalUrl: "/oauth/authorize",
			robots: "noindex, nofollow",
		},
		styles: OAUTH_AUTHORIZE_STYLES,
		bodyClass: "page-oauth-authorize",
		content: { html: content },
	};
}

export function OAuthCallbackPage(): PageBody {
	return {
		seo: {
			title: t("oauthComplete.seo.title"),
			description: t("oauthComplete.seo.description"),
			canonicalUrl: "/oauth/callback",
			robots: "noindex, nofollow",
		},
		styles: OAUTH_CALLBACK_STYLES,
		bodyClass: "page-oauth-callback",
		content: { html: render(OAUTH_CALLBACK_TEMPLATE, {}) },
	};
}

export function OAuthObsidianHandoffPage(handoff: ObsidianHandoff): PageBody {
	const { statusCode, ...view } = obsidianHandoffView(handoff);
	return {
		seo: {
			title: t("oauthObsidian.seo.title"),
			description: t("oauthObsidian.seo.description"),
			canonicalUrl: "/oauth/obsidian",
			robots: "noindex, nofollow",
		},
		styles: OAUTH_OBSIDIAN_HANDOFF_STYLES,
		bodyClass: "page-oauth-obsidian",
		content: { html: render(OAUTH_OBSIDIAN_HANDOFF_TEMPLATE, view) },
		statusCode,
	};
}

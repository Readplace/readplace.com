import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import { LEGAL_PAGE_STYLES } from "./privacy.styles";

const PRIVACY_TEMPLATE = readFileSync(join(__dirname, "privacy.template.html"), "utf-8");

export function PrivacyPage(reporting: "on" | "off" | "pending" | "paused" | "opted-out"): PageBody {
	return {
		seo: {
			title: "Privacy Policy — Readplace",
			description:
				"How Readplace handles your data. Learn what Readplace stores, when Readplace shares data with Meta and how to opt out.",
			canonicalUrl: "https://readplace.com/privacy",
			robots: "noindex, follow",
		},
		styles: LEGAL_PAGE_STYLES,
		bodyClass: "page-privacy",
		content: {
			html: render(PRIVACY_TEMPLATE, {
				canOptOut: reporting !== "off" && reporting !== "opted-out",
				reportingOn: reporting === "on",
				reportingPending: reporting === "pending",
				optedOut: reporting === "opted-out",
			}),
		},
	};
}

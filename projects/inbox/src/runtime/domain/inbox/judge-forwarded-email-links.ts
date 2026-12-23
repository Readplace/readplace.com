import {
	classifyForwardedEmailLink,
	type EmailLinkClassification,
	emailLinkPageKey,
	parseHttpUrl,
} from "@packages/domain/inbox";
import { listEmailAnchors } from "./collect-email-anchors";

function labelPages(html: string): Map<string, string> {
	const labels = new Map<string, string>();
	for (const { href, text } of listEmailAnchors(html)) {
		if (parseHttpUrl(href) === undefined) continue;
		const page = emailLinkPageKey(href);
		labels.set(page, labels.get(page) || text);
	}
	return labels;
}

export function judgeForwardedEmailLinks(input: {
	urls: string[];
	listUnsubscribeUrls: string[];
	html: string;
}): {
	classifications: ReadonlyMap<string, EmailLinkClassification>;
	anchorTexts: ReadonlyMap<string, string | undefined>;
	imageLinks: ReadonlySet<string>;
} {
	const labels = labelPages(input.html);
	const seenPages = new Set<string>();
	const classifications = new Map<string, EmailLinkClassification>();
	const anchorTexts = new Map<string, string | undefined>();
	const imageLinks = new Set<string>();

	for (const url of input.urls) {
		const page = emailLinkPageKey(url);
		const repeated = seenPages.has(page);
		seenPages.add(page);
		anchorTexts.set(url, labels.get(page));

		const classification = classifyForwardedEmailLink({ url, listUnsubscribeUrls: input.listUnsubscribeUrls });
		if (classification.action === "skip") {
			classifications.set(url, classification);
			continue;
		}
		if (repeated) {
			classifications.set(url, { action: "skip", reason: "repeated-link" });
			continue;
		}
		classifications.set(url, classification);
		if (labels.get(page) === "") imageLinks.add(url);
	}

	return { classifications, anchorTexts, imageLinks };
}

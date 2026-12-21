import assert from "node:assert";
import { noExtract, noRecovery, skipCrawl } from "@packages/site-rules";
import type { SiteRules } from "@packages/site-rules";

const HIDING_DECLARATION = /^\s*(?:visibility\s*:\s*hidden|opacity\s*:\s*0)\s*$/i;

export const wechatSiteRules = {
	matches: ({ hostname }) => hostname === "mp.weixin.qq.com",
	onCrawl: skipCrawl,
	recoverContent: noRecovery,
	extract: noExtract,
	transform: ({ document }) => {
		const content = document.querySelector("#js_content");
		if (content === null) return;
		revealContent(content);
		for (const img of Array.from(content.querySelectorAll("img[data-src]:not([src])"))) {
			const dataSrc = img.getAttribute("data-src");
			assert(dataSrc !== null, "the selector only matches images with data-src");
			img.setAttribute("src", dataSrc);
		}
	},
} satisfies SiteRules;

function revealContent(content: Element): void {
	const style = content.getAttribute("style");
	if (style === null) return;
	const kept = style
		.split(";")
		.filter((declaration) => declaration.trim() !== "" && !HIDING_DECLARATION.test(declaration))
		.map((declaration) => declaration.trim());
	content.setAttribute("style", kept.join("; "));
}

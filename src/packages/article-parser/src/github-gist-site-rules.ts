import assert from "node:assert";
import { noExtract, noRecovery, skipCrawl, type SiteRules } from "@packages/site-rules";

const GIST_PATH = /^\/[A-Za-z0-9-]+\/[0-9a-f]+\/?$/;

export const githubGistSiteRules = {
	matches: ({ url, hostname }) => hostname === "gist.github.com" && GIST_PATH.test(new URL(url).pathname),
	onCrawl: skipCrawl,
	recoverContent: noRecovery,
	extract: noExtract,
	transform: ({ document }) => {
		const files = document.querySelectorAll("div.file");
		if (files.length === 0) return;

		const article = document.createElement("article");
		const description = document.querySelector<HTMLElement>("div[itemprop=about]");
		if (description) {
			const heading = document.createElement("h1");
			heading.textContent = description.innerText.trim();
			article.append(heading);
		}

		for (const file of files) {
			const fileName = file.querySelector<HTMLElement>(".gist-blob-name");
			assert(fileName, "every gist file carries its name");
			const name = document.createElement("h2");
			name.textContent = fileName.innerText.trim();
			article.append(name);
			const markdown = file.querySelector("article.markdown-body");
			if (markdown) {
				article.append(...Array.from(markdown.childNodes, (node) => document.importNode(node, true)));
				continue;
			}
			const pre = document.createElement("pre");
			const code = document.createElement("code");
			code.textContent = Array.from(file.querySelectorAll("td.blob-code"), (line) => line.textContent).join("\n");
			pre.append(code);
			article.append(pre);
		}

		document.body.replaceChildren(article);
	},
} satisfies SiteRules;

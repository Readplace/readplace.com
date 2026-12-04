import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { initArticleSiteRules } from "./article-site-rules";
import { readabilityAdditions } from "./readability-additions";
import { initReadabilityParser } from "./readability-parser";

const GIST_URL = "https://gist.github.com/example-maker/0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const noNetwork = () => {
	throw new Error("gist extraction uses the fetched page");
};

const siteRules = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch: noNetwork, logError: noNetwork }).siteRules;

function parsePage(params: { html: string; useSiteRules?: boolean }) {
	const { parseHtml } = initReadabilityParser({
		coverageRules: { inspect: () => [] },
		logWarn: jest.fn(),
		logError: noNetwork,
		siteRules: params.useSiteRules === false ? [] : siteRules,
		readabilityAdditions,
	});
	const result = parseHtml({ url: GIST_URL, documentUrl: GIST_URL, html: params.html, thumbnailUrl: null });
	assert(result.ok);
	return result.article;
}

const BIDI_WARNING = `<div class="flash flash-warn flash-full"><span>This file contains bidirectional Unicode text that may be
	interpreted or compiled differently than what appears below. To review, open the file in an editor that reveals hidden
	Unicode characters.</span><a href="https://github.co/hiddenchars">Learn more about bidirectional Unicode characters</a></div>`;

function codeFile(params: { name: string; lines: readonly string[]; warning?: string }): string {
	const rows = params.lines
		.map((line, index) => `<tr><td class="blob-num js-line-number" data-line-number="${index + 1}"></td>
			<td class="blob-code blob-code-inner js-file-line">${line}</td></tr>`)
		.join("");
	return `<div class="file my-2">
		<div class="file-header"><div class="file-actions"><a href="/example-maker/raw/${params.name}">Raw</a></div>
			<div class="file-info"><a href="#file"><strong class="gist-blob-name">${params.name}</strong></a></div></div>
		<div itemprop="text" class="Box-body blob-wrapper"><div class="js-check-hidden-unicode blob-code-content">
			<template class="js-file-alert-template">${BIDI_WARNING}</template>
			${params.warning ?? ""}
			<table class="highlight tab-size js-file-line-container">${rows}</table>
		</div></div>
	</div>`;
}

function markdownFile(params: { name: string; body: string }): string {
	return `<div class="file my-2">
		<div class="file-header"><div class="file-info"><a href="#file"><strong class="gist-blob-name">${params.name}</strong></a></div></div>
		<div class="Box-body readme blob"><article class="markdown-body entry-content" itemprop="text">${params.body}</article></div>
	</div>`;
}

function gistPage(params: { title: string; description?: string; files: string }): string {
	const about = params.description === undefined ? "" : `<div itemprop="about">${params.description}</div>`;
	return `<!DOCTYPE html><html><head>
		<title>${params.title} · GitHub</title>
		<meta property="og:title" content="${params.title}">
		<meta name="user-login" content="">
	</head><body>
		<header><a href="/">GitHub</a><a href="/login">Sign in</a><a href="/join">Sign up</a></header>
		<main id="gist-pjax-container">
		<div class="gist-detail-intro gist-banner"><p class="lead">Instantly share code, notes, and snippets.</p></div>
		<div class="gisthead pagehead"><div class="px-0">
			<div class="d-flex">
				<div class="author"><a href="/example-maker"><img src="/avatar.png" alt="@example-maker"></a><a href="/example-maker">example-maker</a> / <strong><a href="${GIST_URL}">sample.txt</a></strong>
					<div class="note">Last active 2 years ago</div></div>
				<ul class="d-md-flex">
					<li><a href="/login">Star</a><tool-tip class="sr-only">You must be signed in to star a gist</tool-tip></li>
					<li><a href="/login">Fork</a><tool-tip class="sr-only">You must be signed in to fork a gist</tool-tip></li>
				</ul>
			</div>
			<ul class="d-flex d-md-none"><li><div class="d-inline-flex"><select><option>Embed</option><option>Clone via HTTPS</option><option>Clone via SSH</option></select>
					<label class="sr-only">Clone this repository at &lt;script src="${GIST_URL}.js"&gt;&lt;/script&gt;</label>
					<input value="&lt;script src=&quot;${GIST_URL}.js&quot;&gt;&lt;/script&gt;">
					<p>Embed this gist in your website.</p></div>
				<div class="ml-2"><button>Save</button><tool-tip class="sr-only">Save example-maker/0a1b2c3d to your computer and use it in GitHub Desktop.</tool-tip></div>
				<div class="ml-2"><a href="/archive.zip">Download ZIP</a></div></li></ul>
			<div class="d-flex flex-md-row">
				<nav><a href="#code">Code</a><a href="/revisions">Revisions 1</a><a href="/stargazers">Stars 3</a></nav>
				<div class="d-md-flex"><div class="d-inline-flex"><select><option>Embed</option><option>Clone via HTTPS</option><option>Clone via SSH</option></select>
					<label class="sr-only">Clone this repository at &lt;script src="${GIST_URL}.js"&gt;&lt;/script&gt;</label>
					<input value="&lt;script src=&quot;${GIST_URL}.js&quot;&gt;&lt;/script&gt;">
					<p>Embed this gist in your website.</p></div>
				<div class="ml-2"><button>Save</button><tool-tip class="sr-only">Save example-maker/0a1b2c3d to your computer and use it in GitHub Desktop.</tool-tip></div>
				<div class="ml-2"><a href="/archive.zip">Download ZIP</a></div></div>
			</div>
		</div></div>
		<div class="container-lg"><div class="repository-content gist-content">${about}
			<div id="files">${params.files}</div>
			<div class="js-discussion"><p><a href="/join">Sign up for free</a> to join this conversation on GitHub. Already have an account? <a href="/login">Sign in to comment</a></p></div>
		</div></div></main>
		<footer><p>© 2026 GitHub, Inc. Terms Privacy Security Status Docs Contact Manage cookies Do not share my personal information</p></footer>
	</body></html>`;
}

function renderedText(html: string): string {
	const { document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
	return document.body.textContent.replace(/\s+/g, " ");
}

function preformatted(html: string): string[] {
	const { document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
	return Array.from(document.querySelectorAll("pre"), (pre) => pre.textContent);
}

const shortGist = gistPage({
	title: "Cache busting - a short note",
	description: "Cache busting - a short note",
	files: codeFile({ name: "cache-bust-sample.txt", lines: ["GET /basket?bust=1234567", "GET /v42abc/basket"] }),
});

describe("GitHub Gist page", () => {
	it("keeps a short file's lines in a code block under the gist's description and file name, without the page chrome", () => {
		const article = parsePage({ html: shortGist });

		expect(article.title).toBe("Cache busting - a short note");
		expect(preformatted(article.content)).toEqual(["GET /basket?bust=1234567\nGET /v42abc/basket"]);
		const text = renderedText(article.content);
		expect(text).toContain("cache-bust-sample.txt");
		expect(text).not.toContain("You must be signed in to star");
		expect(text).not.toContain("Clone this repository at");
	});

	it("loses the short file's lines to the page chrome without the rule", () => {
		const text = renderedText(parsePage({ html: shortGist, useSiteRules: false }).content);

		expect(text).not.toContain("GET /basket?bust=1234567");
	});

	it("keeps every line of a longer file in order, without the line numbers or the hidden-Unicode warning", () => {
		const lines = Array.from({ length: 40 }, (_, index) => `    step_${index + 1}(load=${(index + 1) * 5})`);
		const article = parsePage({
			html: gistPage({
				title: "Bench load steps",
				description: "Bench load steps",
				files: codeFile({ name: "bench.py", lines, warning: BIDI_WARNING }),
			}),
		});

		expect(preformatted(article.content)).toEqual([lines.join("\n")]);
		expect(renderedText(article.content)).not.toContain("bidirectional Unicode");
	});

	it("keeps a rendered Markdown file's content and names a gist without a description by its file", () => {
		const article = parsePage({
			html: gistPage({
				title: "workshop-notes.md",
				files: markdownFile({
					name: "workshop-notes.md",
					body: `<h1>Workshop notes</h1><p>The oak handle was cut to twelve centimetres so fingers stay clear of the jaws.</p>
						<ul><li>Sand the jaws before the first clamp test.</li><li>Record the load at each step.</li></ul>`,
				}),
			}),
		});

		expect(article.title).toBe("workshop-notes.md");
		const text = renderedText(article.content);
		expect(text).toContain("The oak handle was cut to twelve centimetres so fingers stay clear of the jaws.");
		expect(text).toContain("Record the load at each step.");
		expect(text).not.toContain("You must be signed in to star");
	});

	it("leaves a gist page without files to the default parser", () => {
		const notFound = `<!DOCTYPE html><html><head><title>Not Found · GitHub</title></head><body>
			<main><h1>This is not the web page you are looking for.</h1>
			<p>${"The gist you followed may have been deleted, or its address may have been typed wrong. ".repeat(4)}</p></main>
		</body></html>`;

		expect(parsePage({ html: notFound }).content).toBe(parsePage({ html: notFound, useSiteRules: false }).content);
	});
});

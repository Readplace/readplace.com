import { DOMParser, parseHTML } from "linkedom";
import { decodeHtml } from "./decode-html";

const FEED_CONTENT_TYPES = new Set([
	"application/rss+xml",
	"application/atom+xml",
	"application/rdf+xml",
	"application/xml",
	"text/xml",
]);
const FEED_START_BYTES = 4096;
const FEED_ROOTS = ["<rss", "<feed", "<rdf:RDF"];
const BLOCK_ELEMENTS =
	"address,article,aside,blockquote,br,dd,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,td,th,tr,ul";
const TAG_NAME_ENDS = new Set([" ", "\t", "\r", "\n", ">"]);

type FeedSource = { buffer: Buffer; contentType: string };

export type FeedPost = { address: string | undefined; title?: string; text?: string };

export type Feed = { title?: string; description?: string; posts: FeedPost[] };

type FeedElement = {
	readonly localName: string;
	readonly textContent: string;
	readonly innerHTML: string;
	readonly children: ArrayLike<FeedElement>;
	getAttributeNode(name: string): { readonly value: string } | null;
};

function mediaTypeOf(contentType: string): string {
	return contentType.split(";")[0].trim().toLowerCase();
}

export function isFeedContentType(contentType: string): boolean {
	return FEED_CONTENT_TYPES.has(mediaTypeOf(contentType));
}

function doctypeEnd(text: string): string {
	const subset = text.indexOf("[");
	return subset !== -1 && subset < text.indexOf(">") ? "]>" : ">";
}

function prologEnd(text: string): string | undefined {
	if (text.startsWith("<!--")) return "-->";
	if (text.startsWith("<?")) return "?>";
	if (text.startsWith("<!DOCTYPE")) return doctypeEnd(text);
	return undefined;
}

function skipProlog(text: string): string {
	let rest = text.trimStart();
	for (let end = prologEnd(rest); end !== undefined; end = prologEnd(rest)) {
		const at = rest.indexOf(end);
		if (at === -1) return "";
		rest = rest.slice(at + end.length).trimStart();
	}
	return rest;
}

export function isFeed(source: FeedSource): boolean {
	const { buffer, contentType } = source;
	if (!isFeedContentType(contentType) && mediaTypeOf(contentType) !== "text/html") return false;
	const start = skipProlog(decodeHtml({ buffer: buffer.subarray(0, FEED_START_BYTES), contentType }));
	return FEED_ROOTS.some((root) => start.startsWith(root) && TAG_NAME_ENDS.has(start.charAt(root.length)));
}

function childrenNamed(parent: FeedElement, name: string): FeedElement[] {
	return Array.from(parent.children).filter((child) => child.localName === name);
}

function collapsed(text: string): string | undefined {
	const words = text.replace(/\s+/g, " ").trim();
	return words === "" ? undefined : words;
}

function plainText(element: FeedElement): string | undefined {
	return collapsed(element.textContent);
}

function markupText(element: FeedElement): string | undefined {
	const markup = element.children.length === 0 ? element.textContent : element.innerHTML;
	const { document } = parseHTML(`<!DOCTYPE html><html><body>${markup}</body></html>`);
	for (const unseen of document.querySelectorAll("script,style")) unseen.remove();
	for (const block of document.querySelectorAll(BLOCK_ELEMENTS)) block.before(document.createTextNode(" "));
	return collapsed(document.body.textContent);
}

function atomTitle(element: FeedElement): string | undefined {
	return element.getAttributeNode("type")?.value === "html" ? markupText(element) : plainText(element);
}

function firstWords(
	parents: FeedElement[],
	field: { name: string; read: (element: FeedElement) => string | undefined },
): string | undefined {
	return parents
		.flatMap((parent) => childrenNamed(parent, field.name))
		.map(field.read)
		.find((words) => words !== undefined);
}

function webAddress(value: string, base?: string): string | undefined {
	const trimmed = value.trim();
	if (trimmed === "") return undefined;
	const url = URL.parse(trimmed, base);
	return url?.protocol === "http:" || url?.protocol === "https:" ? url.href : undefined;
}

function itemAddress(item: FeedElement, base: string): string | undefined {
	const links = childrenNamed(item, "link").map((link) => webAddress(link.textContent, base));
	const guids = childrenNamed(item, "guid")
		.filter((guid) => guid.getAttributeNode("isPermaLink")?.value !== "false")
		.map((guid) => webAddress(guid.textContent));
	return [...links, ...guids].find((address) => address !== undefined);
}

function entryAddress(entry: FeedElement, base: string): string | undefined {
	return childrenNamed(entry, "link")
		.filter((link) => (link.getAttributeNode("rel")?.value ?? "alternate") === "alternate")
		.map((link) => webAddress(link.getAttributeNode("href")?.value ?? "", base))
		.find((address) => address !== undefined);
}

function readRss(roots: FeedElement[], base: string): Feed {
	const channels = roots.flatMap((root) => childrenNamed(root, "channel"));
	return {
		title: firstWords(channels, { name: "title", read: plainText }),
		description: firstWords(channels, { name: "description", read: markupText }),
		posts: [...roots, ...channels]
			.flatMap((parent) => childrenNamed(parent, "item"))
			.map((item) => ({
				address: itemAddress(item, base),
				title: firstWords([item], { name: "title", read: plainText }),
				text: firstWords([item], { name: "description", read: markupText }),
			})),
	};
}

function readAtom(feeds: FeedElement[], base: string): Feed {
	return {
		title: firstWords(feeds, { name: "title", read: atomTitle }),
		description: firstWords(feeds, { name: "subtitle", read: markupText }),
		posts: feeds
			.flatMap((feed) => childrenNamed(feed, "entry"))
			.map((entry) => ({
				address: entryAddress(entry, base),
				title: firstWords([entry], { name: "title", read: atomTitle }),
				text:
					firstWords([entry], { name: "summary", read: markupText }) ??
					firstWords([entry], { name: "content", read: markupText }),
			})),
	};
}

function withoutCredentials(address: string): string {
	const url = new URL(address);
	url.username = "";
	url.password = "";
	return url.href;
}

export function readFeed(source: FeedSource & { baseUrl: string }): Feed | undefined {
	if (!isFeed(source)) return undefined;
	const document = new DOMParser().parseFromString(decodeHtml(source), "text/xml");
	const base = withoutCredentials(source.baseUrl);
	const roots: FeedElement[] = Array.from(document.children);
	const feeds = roots.filter((root) => root.localName === "feed");
	return feeds.length === 0 ? readRss(roots, base) : readAtom(feeds, base);
}

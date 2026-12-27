import { DOMParser } from "linkedom";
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
const TAG_NAME_ENDS = new Set([" ", "\t", "\r", "\n", ">"]);

type FeedSource = { buffer: Buffer; contentType: string };

type FeedPost = { address: string | undefined };

type Feed = { posts: FeedPost[] };

type FeedElement = {
	readonly localName: string;
	readonly textContent: string;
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

function isFeed(source: FeedSource): boolean {
	const { buffer, contentType } = source;
	if (!isFeedContentType(contentType) && mediaTypeOf(contentType) !== "text/html") return false;
	const start = skipProlog(decodeHtml({ buffer: buffer.subarray(0, FEED_START_BYTES), contentType }));
	return FEED_ROOTS.some((root) => start.startsWith(root) && TAG_NAME_ENDS.has(start.charAt(root.length)));
}

function childrenNamed(parent: FeedElement, name: string): FeedElement[] {
	return Array.from(parent.children).filter((child) => child.localName === name);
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

function postsOf(root: FeedElement, base: string): FeedPost[] {
	if (root.localName === "feed") {
		return childrenNamed(root, "entry").map((entry) => ({ address: entryAddress(entry, base) }));
	}
	return [root, ...childrenNamed(root, "channel")]
		.flatMap((parent) => childrenNamed(parent, "item"))
		.map((item) => ({ address: itemAddress(item, base) }));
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
	return { posts: roots.flatMap((root) => postsOf(root, base)) };
}

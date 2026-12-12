import assert from "node:assert";
import { parseHTML } from "linkedom";
import { z } from "zod";
import { parseYouTubeEmbed } from "@packages/crawl-article";
import { noRecovery, noTransform, skipCrawl } from "@packages/site-rules";
import type { SiteArticleContent, SiteRules } from "@packages/site-rules";

const YOUTUBE_ORIGIN = "https://www.youtube.com";
const SCRIPT_PREFIX = "var ytInitialData = ";

const VideoId = z.string().regex(/^[A-Za-z0-9_-]+$/);

const InnertubeCommand = z.object({
	commandMetadata: z.object({ webCommandMetadata: z.object({ url: z.string() }) }),
	watchEndpoint: z.object({ videoId: VideoId, startTimeSeconds: z.number().default(0) }).optional(),
});
type InnertubeCommand = z.infer<typeof InnertubeCommand>;

const CommandRun = z.object({
	startIndex: z.number(),
	length: z.number(),
	onTap: z.object({ innertubeCommand: InnertubeCommand }),
});
type CommandRun = z.infer<typeof CommandRun>;

const Description = z.object({ content: z.string(), commandRuns: z.array(CommandRun).default([]) });
type Description = z.infer<typeof Description>;

const PrimaryInfo = z.object({
	title: z.object({ runs: z.array(z.object({ text: z.string() })).min(1) }),
	dateText: z.object({ simpleText: z.string() }),
	viewCount: z.object({ videoViewCountRenderer: z.object({ viewCount: z.object({ simpleText: z.string() }) }) }),
});

const ChannelRun = z.object({
	text: z.string(),
	navigationEndpoint: z.object({ browseEndpoint: z.object({ canonicalBaseUrl: z.string() }) }),
});

const VideoOwner = z.union([
	z.object({ title: z.object({ runs: z.tuple([ChannelRun]).rest(z.unknown()) }) }),
	z.object({ attributedTitle: z.object({ content: z.string() }) }),
]);
type VideoOwner = z.infer<typeof VideoOwner>;

const SecondaryInfo = z.object({
	owner: z.object({ videoOwnerRenderer: VideoOwner }),
	attributedDescription: Description.default({ content: "", commandRuns: [] }),
});

const ByRendererKey = z.array(z.record(z.string(), z.unknown())).transform((entries) => Object.assign({}, ...entries));

const WatchResults = ByRendererKey.pipe(z.object({ videoPrimaryInfoRenderer: PrimaryInfo, videoSecondaryInfoRenderer: SecondaryInfo }));

const YtInitialData = z.object({
	currentVideoEndpoint: z.object({ watchEndpoint: z.object({ videoId: VideoId }) }),
	contents: z.object({
		twoColumnWatchNextResults: z.object({
			results: z.object({ results: z.object({ contents: WatchResults }) }),
		}),
	}),
});
type YtInitialData = z.infer<typeof YtInitialData>;

const SimpleText = z.object({ simpleText: z.string() });

const ReelHeader = z.object({
	channel: SimpleText,
	views: SimpleText,
	publishDate: SimpleText,
	channelNavigationEndpoint: z.object({ commandMetadata: z.object({ webCommandMetadata: z.object({ url: z.string() }) }) }),
});

const ReelDescription = z
	.object({ runs: z.array(z.object({ text: z.string() })) })
	.transform(({ runs }): Description => ({ content: runs.map((run) => run.text).join(""), commandRuns: [] }));

const ReelItems = ByRendererKey.pipe(
	z.object({
		videoTitleHeaderViewModel: z.object({ videoTitle: z.object({ content: z.string() }) }),
		videoDescriptionHeaderRenderer: ReelHeader,
		expandableVideoDescriptionBodyRenderer: z.object({
			descriptionBodyText: ReelDescription.default({ content: "", commandRuns: [] }),
		}),
	}),
);

const ReelInitialData = z.object({
	engagementPanels: z
		.array(z.object({ engagementPanelSectionListRenderer: z.object({ content: z.record(z.string(), z.unknown()) }) }))
		.transform((panels) => Object.assign({}, ...panels.map((panel) => panel.engagementPanelSectionListRenderer.content)))
		.pipe(z.object({ structuredDescriptionContentRenderer: z.object({ items: ReelItems }) })),
});
type ReelInitialData = z.infer<typeof ReelInitialData>;

const ReelMarker = z.object({ overlay: z.object({ reelPlayerOverlayRenderer: z.object({}) }) });

type YouTubePage = { kind: "watch"; data: YtInitialData } | { kind: "reel"; data: ReelInitialData };

const MISSING_INITIAL_DATA = "no ytInitialData";

export function initYouTubeSiteRules(deps: {
	logInfo: (message: string) => void;
	logError: (message: string, error?: Error) => void;
}) {
	return {
		matches: ({ url }) => parseYouTubeEmbed(url)?.kind === "video",
		onCrawl: skipCrawl,
		recoverContent: noRecovery,
		extract: ({ html }, { savedUrl }): SiteArticleContent | undefined => {
			const { document } = parseHTML(html);
			const read = readYtInitialData(document);
			if (!read.ok) {
				const message = `[YouTubeSiteRule] declined ${savedUrl}: ${read.reason}`;
				if (read.reason === MISSING_INITIAL_DATA) deps.logInfo(JSON.stringify({ level: "INFO", message }));
				else deps.logError(message);
				return undefined;
			}
			if (read.page.kind === "reel") return buildShort({ document, data: read.page.data, savedUrl });
			return buildWatchPage({ document, data: read.page.data });
		},
		transform: noTransform,
	} satisfies SiteRules;
}

function readYtInitialData(document: Document): { ok: true; page: YouTubePage } | { ok: false; reason: string } {
	const text =
		Array.from(document.querySelectorAll("script"))
			.map((script) => String(script.textContent).trim())
			.find((scriptText) => scriptText.startsWith(SCRIPT_PREFIX)) ??
		document.querySelector("script#yt-initial-data")?.textContent;
	if (!text) return { ok: false, reason: MISSING_INITIAL_DATA };

	let raw: unknown;
	try {
		raw = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
	} catch {
		return { ok: false, reason: "ytInitialData is not JSON" };
	}

	if (ReelMarker.safeParse(raw).success) {
		const reel = ReelInitialData.safeParse(raw);
		if (!reel.success) return { ok: false, reason: firstIssue(reel.error) };
		return { ok: true, page: { kind: "reel", data: reel.data } };
	}
	const parsed = YtInitialData.safeParse(raw);
	if (!parsed.success) return { ok: false, reason: firstIssue(parsed.error) };
	return { ok: true, page: { kind: "watch", data: parsed.data } };
}

function firstIssue(error: z.ZodError): string {
	const [issue] = error.issues;
	return `${issue.path.join(".")}: ${issue.message}`;
}

function buildWatchPage(params: { document: Document; data: YtInitialData }): SiteArticleContent {
	const { document, data } = params;
	const videoId = data.currentVideoEndpoint.watchEndpoint.videoId;
	const { videoPrimaryInfoRenderer: primary, videoSecondaryInfoRenderer: secondary } =
		data.contents.twoColumnWatchNextResults.results.results.contents;

	const container = document.createElement("div");

	const embed = document.createElement("iframe");
	embed.setAttribute("src", `${YOUTUBE_ORIGIN}/embed/${videoId}`);
	container.appendChild(embed);

	container.appendChild(
		metadataLine({
			document,
			channel: channelNode({ document, owner: secondary.owner.videoOwnerRenderer }),
			date: primary.dateText.simpleText,
			views: primary.viewCount.videoViewCountRenderer.viewCount.simpleText,
		}),
	);

	appendDescription({ document, container, description: secondary.attributedDescription });

	return {
		title: primary.title.runs.map((run) => run.text).join(""),
		excerpt: secondary.attributedDescription.content.replace(/\s+/g, " ").trim(),
		bodyHtml: container.innerHTML,
	};
}

function buildShort(params: { document: Document; data: ReelInitialData; savedUrl: string }): SiteArticleContent {
	const { document, data } = params;
	const embed = parseYouTubeEmbed(params.savedUrl);
	assert(embed?.kind === "video", "a reel page is only read for a saved YouTube video URL");
	const {
		videoTitleHeaderViewModel: titleHeader,
		videoDescriptionHeaderRenderer: header,
		expandableVideoDescriptionBodyRenderer: body,
	} = data.engagementPanels.structuredDescriptionContentRenderer.items;

	const container = document.createElement("div");

	const iframe = document.createElement("iframe");
	iframe.setAttribute("src", `${YOUTUBE_ORIGIN}/embed/${embed.videoId}`);
	container.appendChild(iframe);

	container.appendChild(
		metadataLine({
			document,
			channel: channelLink({
				document,
				name: header.channel.simpleText,
				path: header.channelNavigationEndpoint.commandMetadata.webCommandMetadata.url,
			}),
			date: header.publishDate.simpleText,
			views: header.views.simpleText,
		}),
	);

	appendDescription({ document, container, description: body.descriptionBodyText });

	return {
		title: titleHeader.videoTitle.content,
		excerpt: body.descriptionBodyText.content.replace(/\s+/g, " ").trim(),
		bodyHtml: container.innerHTML,
	};
}

function metadataLine(params: { document: Document; channel: Node; date: string; views: string }): Element {
	const line = params.document.createElement("p");
	line.appendChild(params.channel);
	line.appendChild(params.document.createTextNode(` · ${params.date} · ${params.views}`));
	return line;
}

function channelNode(params: { document: Document; owner: VideoOwner }): Node {
	const { document, owner } = params;
	if ("attributedTitle" in owner) return document.createTextNode(owner.attributedTitle.content);
	const [channel] = owner.title.runs;
	return channelLink({ document, name: channel.text, path: channel.navigationEndpoint.browseEndpoint.canonicalBaseUrl });
}

function channelLink(params: { document: Document; name: string; path: string }): Element {
	const link = params.document.createElement("a");
	link.setAttribute("href", new URL(params.path, YOUTUBE_ORIGIN).href);
	link.textContent = params.name;
	return link;
}

function appendDescription(params: { document: Document; container: Element; description: Description }): void {
	const { document, container, description } = params;
	let paragraph: Element | undefined;
	let list: Element | undefined;
	let lineStart = 0;
	for (const line of description.content.split("\n")) {
		const start = lineStart;
		lineStart += line.length + 1;
		if (line === "") {
			paragraph = undefined;
			list = undefined;
			continue;
		}
		const runs = description.commandRuns.filter(
			(run) => run.startIndex >= start && run.startIndex + run.length <= start + line.length,
		);
		const isChapter = runs.some(
			(run) => run.startIndex === start && run.onTap.innertubeCommand.watchEndpoint !== undefined,
		);
		if (isChapter) {
			paragraph = undefined;
			if (!list) {
				list = document.createElement("ul");
				container.appendChild(list);
			}
			const item = document.createElement("li");
			appendLine({ document, parent: item, line, start, runs });
			list.appendChild(item);
			continue;
		}
		list = undefined;
		if (paragraph) {
			paragraph.appendChild(document.createElement("br"));
		} else {
			paragraph = document.createElement("p");
			container.appendChild(paragraph);
		}
		appendLine({ document, parent: paragraph, line, start, runs });
	}
}

function appendLine(params: {
	document: Document;
	parent: Element;
	line: string;
	start: number;
	runs: readonly CommandRun[];
}): void {
	const { document, parent, line } = params;
	let cursor = 0;
	for (const run of params.runs) {
		const from = run.startIndex - params.start;
		parent.appendChild(document.createTextNode(line.slice(cursor, from)));
		const link = document.createElement("a");
		link.setAttribute("href", hrefOf(run.onTap.innertubeCommand));
		link.textContent = line.slice(from, from + run.length);
		parent.appendChild(link);
		cursor = from + run.length;
	}
	parent.appendChild(document.createTextNode(line.slice(cursor)));
}

function hrefOf(command: InnertubeCommand): string {
	const moment = command.watchEndpoint;
	if (moment) return `${YOUTUBE_ORIGIN}/watch?v=${moment.videoId}&t=${moment.startTimeSeconds}s`;
	const url = new URL(command.commandMetadata.webCommandMetadata.url, YOUTUBE_ORIGIN);
	if (url.pathname !== "/redirect") return url.href;
	return url.searchParams.get("q") ?? url.href;
}

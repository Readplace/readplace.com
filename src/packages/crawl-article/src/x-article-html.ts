import { z } from "zod";
import { escapeHtmlText } from "./pdf-html-helpers";

const EntityKey = z.union([z.string(), z.number()]).transform(String);

const StyleRange = z.object({ offset: z.number(), length: z.number(), style: z.string() });
const EntityRange = z.object({ offset: z.number(), length: z.number(), key: EntityKey });

const Block = z.object({
	type: z.string(),
	text: z.string(),
	inline_style_ranges: z.array(StyleRange),
	entity_ranges: z.array(EntityRange),
});
type Block = z.infer<typeof Block>;

const Entity = z.union([
	z.object({ type: z.literal("LINK"), data: z.object({ url: z.string() }) }),
	z.object({ type: z.literal("MEDIA"), data: z.object({ media_items: z.array(z.object({ media_id: z.string() })) }) }),
	z.object({ type: z.literal("TWEET"), data: z.object({ tweet_id: z.string().regex(/^\d+$/) }) }),
	z.unknown().transform(() => ({ type: "other" as const })),
]);
type Entity = z.infer<typeof Entity>;

const MediaInfo = z.object({ original_img_url: z.string() });
const MediaImage = z.object({ media_id: z.string(), media_info: MediaInfo });

const Article = z.object({
	title: z.string(),
	content_state: z.object({
		blocks: z.array(Block),
		entity_map: z.array(z.object({ key: EntityKey, value: Entity })),
	}),
	media_entities: z.array(z.unknown()).catch([]),
	cover_media_results: z.object({ result: z.object({ media_info: MediaInfo }) }).optional().catch(undefined),
	metadata: z
		.object({ first_published_at_secs: z.number().transform((secs) => new Date(secs * 1000)).pipe(z.date()) })
		.optional()
		.catch(undefined),
});

const ArticleByTweetIdAnswer = z.object({
	data: z.object({
		tweet_result_by_rest_id: z.object({
			result: z.object({ article: z.object({ article_results: z.object({ result: Article }) }) }),
		}),
	}),
});

const LIST_TAGS = new Map([
	["unordered-list-item", "ul"],
	["ordered-list-item", "ol"],
]);

const BLOCK_TAGS = new Map([
	["header-one", "h2"],
	["header-two", "h3"],
	["header-three", "h4"],
	["header-four", "h5"],
	["header-five", "h6"],
	["header-six", "h6"],
	["blockquote", "blockquote"],
	["code-block", "pre"],
	["atomic", "figure"],
]);

type Span = { start: number; end: number };
type Range = { offset: number; length: number };

function cutAtRangeEdges(span: Span, ranges: readonly Range[]): Span[] {
	const innerEdges = ranges
		.flatMap(({ offset, length }) => [offset, offset + length])
		.filter((edge) => edge > span.start && edge < span.end);
	const ends = [...new Set([...innerEdges, span.end])].sort((a, b) => a - b);
	return ends.map((end, index) => ({ start: index === 0 ? span.start : ends[index - 1], end }));
}

const covers = (range: Range, span: Span): boolean =>
	range.offset <= span.start && range.offset + range.length >= span.end;

function styledText(block: Block, chunk: Span): string {
	return cutAtRangeEdges(chunk, block.inline_style_ranges)
		.map((piece) => {
			const styles = new Set(block.inline_style_ranges.filter((range) => covers(range, piece)).map(({ style }) => style));
			const escaped = escapeHtmlText(block.text.slice(piece.start, piece.end));
			const text = block.type === "code-block" ? escaped : escaped.replaceAll("\n", "<br>");
			const bolded = styles.has("Bold") ? `<strong>${text}</strong>` : text;
			return styles.has("Italic") ? `<em>${bolded}</em>` : bolded;
		})
		.join("");
}

type ArticleLookups = { entities: ReadonlyMap<string, Entity>; imageUrls: ReadonlyMap<string, string> };

function inlineHtml(block: Block, { entities, imageUrls }: ArticleLookups): string {
	return cutAtRangeEdges({ start: 0, end: block.text.length }, block.entity_ranges)
		.map((chunk) => {
			const text = styledText(block, chunk);
			const range = block.entity_ranges.find((candidate) => covers(candidate, chunk));
			const entity = range && entities.get(range.key);
			switch (entity?.type) {
				case "LINK":
					return `<a href="${escapeHtmlText(entity.data.url)}">${text}</a>`;
				case "MEDIA":
					return entity.data.media_items
						.flatMap(({ media_id }) => imageUrls.get(media_id) ?? [])
						.map((url) => `<img src="${escapeHtmlText(url)}" alt="">`)
						.join("");
				case "TWEET": {
					const url = `https://x.com/i/web/status/${entity.data.tweet_id}`;
					return `<a href="${url}">${url}</a>`;
				}
				default:
					return text;
			}
		})
		.join("");
}

function blocksHtml(blocks: readonly Block[], lookups: ArticleLookups): string {
	return blocks
		.map((block, index) => {
			const inner = inlineHtml(block, lookups);
			const listTag = LIST_TAGS.get(block.type);
			if (listTag === undefined) {
				const tag = BLOCK_TAGS.get(block.type) ?? "p";
				return `<${tag}>${inner}</${tag}>`;
			}
			const opening = blocks[index - 1]?.type === block.type ? "" : `<${listTag}>`;
			const closing = blocks[index + 1]?.type === block.type ? "" : `</${listTag}>`;
			return `${opening}<li>${inner}</li>${closing}`;
		})
		.join("");
}

export function xArticleHtml(answer: unknown): { ok: true; html: string } | { ok: false; issue: string } {
	const parsed = ArticleByTweetIdAnswer.safeParse(answer);
	if (!parsed.success) return { ok: false, issue: parsed.error.issues[0].path.join(".") };

	const article = parsed.data.data.tweet_result_by_rest_id.result.article.article_results.result;
	const lookups: ArticleLookups = {
		entities: new Map(article.content_state.entity_map.map(({ key, value }) => [key, value])),
		imageUrls: new Map(
			article.media_entities.flatMap((candidate) => {
				const image = MediaImage.safeParse(candidate);
				return image.success ? [[image.data.media_id, image.data.media_info.original_img_url] as const] : [];
			}),
		),
	};
	const title = escapeHtmlText(article.title);
	const cover = article.cover_media_results
		? `<meta property="og:image" content="${escapeHtmlText(article.cover_media_results.result.media_info.original_img_url)}">`
		: "";
	const published = article.metadata
		? `<meta property="article:published_time" content="${article.metadata.first_published_at_secs.toISOString()}">`
		: "";
	return {
		ok: true,
		html:
			`<html><head><title>${title}</title>${cover}${published}</head>` +
			`<body><article><h1>${title}</h1>${blocksHtml(article.content_state.blocks, lookups)}</article></body></html>`,
	};
}

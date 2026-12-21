import { createHash } from "node:crypto";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { ContentProvider } from "@packages/provider-contracts/article-store";
import { initPrepareBook, initReadBookSection, type ReadBookSection } from "./reader-book";
import type { ReaderBook } from "./s3-reader-book";

// Local saves have no candidate objects or background preparation worker.
// Pin the production preparation and read paths to one in-memory snapshot.
export function initInMemoryReadBookSection(readContent: ContentProvider): ReadBookSection {
	return async (input) => {
		const html = await readContent(ArticleResourceUniqueId.parse(input.url));
		if (!html) return undefined;
		const key = createHash("sha256").update(html).digest("hex");
		const readLocation = async () => ({ bucket: "memory", key });
		let prepared: ReaderBook | undefined;
		await initPrepareBook({
			readLocation,
			get: async () => ({ Body: { transformToString: async () => html } }),
			writeBook: async ({ book }) => {
				prepared = book;
			},
		})(input.url);
		return initReadBookSection({
			readLocation,
			readSection: async ({ requested = 1 }) => {
				if (!prepared) return undefined;
				const { pages, anchors, outlineHtml } = prepared;
				const current = pages[requested - 1] === undefined ? 1 : requested;
				return { current, total: pages.length, html: pages[current - 1], anchors, outlineHtml };
			},
		})(input);
	};
}

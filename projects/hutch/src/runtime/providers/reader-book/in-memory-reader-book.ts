import assert from "node:assert";
import { createHash } from "node:crypto";
import { type GetObjectCommand, NoSuchKey, type PutObjectCommand } from "@aws-sdk/client-s3";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { ContentProvider } from "@packages/provider-contracts/article-store";
import type { ReadCanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import {
	initPrepareBook,
	initReadBookHighlightSource,
	initReadBookSection,
	type ReadBookHighlightSource,
	type ReadBookSection,
} from "./reader-book";
import { initS3ReaderBook } from "./s3-reader-book";

const BUCKET = "memory";

function inMemoryObjects() {
	const objects = new Map<string, string>();
	const get = async ({ input }: GetObjectCommand) => {
		assert(input.Key, "an object read names its key");
		const body = objects.get(input.Key);
		if (body === undefined) throw new NoSuchKey({ message: "No such key", $metadata: {} });
		const range = /^bytes=(\d+)-(\d+)$/.exec(input.Range ?? "");
		const bytes = Buffer.from(body);
		const served = range === null ? body : bytes.subarray(Number(range[1]), Number(range[2]) + 1).toString();
		return { Body: { transformToString: async () => served } };
	};
	const put = async ({ input }: PutObjectCommand) => {
		assert(input.Key && typeof input.Body === "string", "an object write names its key and text");
		objects.set(input.Key, input.Body);
	};
	return { objects, get, put };
}

// Local saves have no candidate objects or background preparation worker.
// Pin the production preparation and read paths to one in-memory snapshot.
export function initInMemoryReaderBook(deps: {
	readContent: ContentProvider;
	readCanonicalSnapshot: ReadCanonicalSnapshot;
	appOrigin: string;
}): { readBookSection: ReadBookSection; readBookHighlightSource: ReadBookHighlightSource } {
	const { objects, get, put } = inMemoryObjects();
	const storage = initS3ReaderBook({ get, put });
	const locate = async (url: string) => {
		const html = await deps.readContent(ArticleResourceUniqueId.parse(url));
		if (!html) return undefined;
		const key = createHash("sha256").update(html).digest("hex");
		if (!objects.has(key)) {
			objects.set(key, html);
			await initPrepareBook({
				readLocation: async () => ({ bucket: BUCKET, key }),
				get,
				writeBook: storage.writeBook,
				readCanonicalSnapshot: deps.readCanonicalSnapshot,
				appOrigin: deps.appOrigin,
			})(url);
		}
		return { bucket: BUCKET, key };
	};
	return {
		readBookSection: async (input) => {
			const location = await locate(input.url);
			if (!location) return undefined;
			return initReadBookSection({ readLocation: async () => location, readSection: storage.readSection })(input);
		},
		readBookHighlightSource: async (url) => {
			const location = await locate(url);
			if (!location) return undefined;
			return initReadBookHighlightSource({ readLocation: async () => location, readText: storage.readText })(url);
		},
	};
}

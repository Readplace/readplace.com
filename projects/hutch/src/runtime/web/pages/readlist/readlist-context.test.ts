import type { ReadlistFilter } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema, DEFAULT_READLIST } from "@packages/domain/readlist";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import type { ReadlistDefinitionData } from "@packages/provider-contracts/article-store";
import type { HomeReadlistPreference } from "@packages/provider-contracts/auth";
import { initResolveReadlistContext, readlistToFileInto } from "./readlist-context";

const WORK = { slug: ReadlistSlugSchema.parse("work"), label: "Work", closing: false };

describe("readlistToFileInto", () => {
	it("names the readlist a save must be filed into when the reader addressed one of their own", () => {
		expect(
			readlistToFileInto({
				state: { readlist: WORK.slug, tab: "queue", page: 1 },
				activeReadlist: WORK,
				readlists: [DEFAULT_READLIST, WORK],
				activePurpose: undefined,
				definitions: [],
				pinnedReadlists: [],
			}),
		).toEqual(WORK.slug);
	});

	it("names no readlist for the default one, whose save is the mainline write the caller already made", () => {
		expect(
			readlistToFileInto({
				state: { readlist: DEFAULT_READLIST_SLUG, tab: "queue", page: 1 },
				activeReadlist: DEFAULT_READLIST,
				readlists: [DEFAULT_READLIST, WORK],
				activePurpose: undefined,
				definitions: [],
				pinnedReadlists: [],
			}),
		).toEqual(undefined);
	});
});

describe("initResolveReadlistContext", () => {
	const READER = UserIdSchema.parse("reader-1");

	function discoveryFor(input: {
		query: Record<string, unknown>;
		cookie?: string;
		authorization?: string;
		remembered?: ReadlistFilter;
	}) {
		const asked: string[] = [];
		const resolve = initResolveReadlistContext({
			listReadlistDefinitions: async () => [],
			findSessionReadlistFilter: async (sessionId) => {
				asked.push(sessionId);
				return input.remembered;
			},
		});
		return resolve({ query: input.query, headers: { cookie: input.cookie, authorization: input.authorization } }, READER).then((context) => ({
			discovery: context.state.discovery,
			asked,
		}));
	}

	it("applies the session's remembered filter to a link that names none, beside the link's search", async () => {
		const { discovery, asked } = await discoveryFor({
			query: { q: "focus" },
			cookie: "hutch_sid=session-1",
			remembered: { time: ["5-10"], saved: ["week"] },
		});

		expect(discovery).toEqual({ q: "focus", time: ["5-10"], saved: ["week"] });
		expect(asked).toEqual(["session-1"]);
	});

	it("lets the filters a link names win over the remembered ones", async () => {
		const { discovery } = await discoveryFor({
			query: { saved: "older" },
			cookie: "hutch_sid=session-1",
			remembered: { time: ["5-10"], saved: [] },
		});

		expect(discovery).toEqual({ q: undefined, time: [], saved: ["older"] });
	});

	it("leaves the link as it is when the session remembers no filter", async () => {
		const { discovery } = await discoveryFor({ query: {}, cookie: "hutch_sid=session-1" });

		expect(discovery).toBe(undefined);
	});

	it("asks for no remembered filter when the request carries no session", async () => {
		const { discovery, asked } = await discoveryFor({ query: {}, remembered: { time: ["5-10"], saved: [] } });

		expect(discovery).toBe(undefined);
		expect(asked).toEqual([]);
	});

	it("keeps the remembered filter away from a token-authenticated client, even one that also sends the session cookie", async () => {
		const { discovery, asked } = await discoveryFor({
			query: {},
			cookie: "hutch_sid=session-1",
			authorization: "Bearer token",
			remembered: { time: ["5-10"], saved: [] },
		});

		expect(discovery).toBe(undefined);
		expect(asked).toEqual([]);
	});

	it("carries the purpose of the readlist the reader is on, so every tab can show it", async () => {
		const resolve = initResolveReadlistContext({
			listReadlistDefinitions: async () => [
				{ slug: WORK.slug, label: WORK.label, createdAt: new Date("2026-11-01T00:00:00Z"),
					filing: { mode: "smart", purpose: "Papers for the team offsite", revision: 1, effectiveAt: new Date("2026-11-02T00:00:00Z") },
				},
			],
			findSessionReadlistFilter: async () => undefined,
		});

		const context = await resolve({ query: { queue: WORK.slug }, headers: {} }, READER);

		expect(context.activePurpose).toEqual("Papers for the team offsite");
	});

	it("carries no purpose for a readlist that has none", async () => {
		const resolve = initResolveReadlistContext({
			listReadlistDefinitions: async () => [
				{ slug: WORK.slug, label: WORK.label, createdAt: new Date("2026-11-01T00:00:00Z") },
			],
			findSessionReadlistFilter: async () => undefined,
		});

		const context = await resolve({ query: { queue: WORK.slug }, headers: {} }, READER);

		expect(context.activePurpose).toBe(undefined);
	});

	it("carries no purpose for a manual readlist", async () => {
		const resolve = initResolveReadlistContext({
			listReadlistDefinitions: async () => [
				{ slug: WORK.slug, label: WORK.label, createdAt: new Date("2026-11-01T00:00:00Z"), filing: { mode: "manual" } },
			],
			findSessionReadlistFilter: async () => undefined,
		});

		const context = await resolve({ query: { queue: WORK.slug }, headers: {} }, READER);

		expect(context.activeReadlist).toEqual(WORK);
		expect(context.activePurpose).toBe(undefined);
	});

	describe("startup reads", () => {
		function held<T>() {
			const release: { resolve: (value: T) => void } = { resolve: () => {} };
			const promise = new Promise<T>((resolve) => { release.resolve = resolve; });
			return { promise, release: release.resolve };
		}

		it("starts the definitions, the remembered filter and the home preference before any of them answers", async () => {
			const started: string[] = [];
			const definitions = held<ReadlistDefinitionData[]>();
			const remembered = held<ReadlistFilter | undefined>();
			const preference = held<HomeReadlistPreference | undefined>();
			const resolve = initResolveReadlistContext({
				listReadlistDefinitions: () => { started.push("definitions"); return definitions.promise; },
				findSessionReadlistFilter: () => { started.push("remembered"); return remembered.promise; },
			});
			const createdAt = new Date("2026-11-01T00:00:00Z");

			const context = resolve({ query: {}, headers: { cookie: "hutch_sid=session-1" } }, READER, {
				findHomeReadlist: () => { started.push("home"); return preference.promise; },
				open: true,
			});
			try {
				await Promise.resolve();
				expect(started.sort()).toEqual(["definitions", "home", "remembered"]);
			} finally {
				definitions.release([{ slug: WORK.slug, label: WORK.label, createdAt }]);
				remembered.release(undefined);
				preference.release({ slug: WORK.slug, createdAt: createdAt.toISOString() });
			}

			const resolved = await context;
			expect([resolved.state.readlist, resolved.home?.slug, resolved.home?.entry]).toEqual([WORK.slug, WORK.slug, WORK.slug]);
		});

		it("reads no home preference for a caller that asks for no home", async () => {
			const resolve = initResolveReadlistContext({
				listReadlistDefinitions: async () => [],
				findSessionReadlistFilter: async () => undefined,
			});

			const context = await resolve({ query: {}, headers: {} }, READER);

			expect(context.home).toBe(undefined);
		});

		it("carries a home on the context even when the reader stored none", async () => {
			const resolve = initResolveReadlistContext({
				listReadlistDefinitions: async () => [],
				findSessionReadlistFilter: async () => undefined,
			});

			const context = await resolve({ query: {}, headers: {} }, READER, { findHomeReadlist: async () => undefined, open: true });

			expect(context.home?.entry).toEqual(DEFAULT_READLIST_SLUG);
		});

		it("fails the context when the home preference read fails, rather than opening another readlist", async () => {
			const resolve = initResolveReadlistContext({
				listReadlistDefinitions: async () => [],
				findSessionReadlistFilter: async () => undefined,
			});

			await expect(resolve({ query: {}, headers: {} }, READER, {
				findHomeReadlist: async () => { throw new Error("home read failed"); },
				open: true,
			})).rejects.toThrow("home read failed");
		});
	});

	describe("source eligibility of a remembered source", () => {
		function resolverFor(eligible: boolean) {
			const checked: { userId: UserId; slug: string }[] = [];
			const resolve = initResolveReadlistContext({
				sourcesEligible: async (userId, slug) => { checked.push({ userId, slug }); return eligible; },
				listReadlistDefinitions: async () => [{ slug: WORK.slug, label: WORK.label, createdAt: new Date("2026-11-01T00:00:00Z") }],
				findSessionReadlistFilter: async () => ({ time: ["5-10"], saved: [], managedSource: "bulk" }),
			});
			return { resolve, checked };
		}

		it.each([true, false])("records the check it ran to restore a remembered source (eligible: %s)", async (eligible) => {
			const { resolve, checked } = resolverFor(eligible);

			const context = await resolve({ query: { queue: WORK.slug }, headers: { cookie: "hutch_sid=session-1" } }, READER);

			expect(checked).toEqual([{ userId: READER, slug: WORK.slug }]);
			expect(context.sourceEligibility).toEqual({ slug: WORK.slug, eligible });
			expect(context.state.managedSource).toBe(eligible ? "bulk" : undefined);
			expect(context.state.discovery?.time).toEqual(["5-10"]);
		});

		it("records no check when the link names its own source", async () => {
			const { resolve, checked } = resolverFor(true);

			const context = await resolve({ query: { queue: WORK.slug, source: "bulk" }, headers: { cookie: "hutch_sid=session-1" } }, READER);

			expect([checked, context.sourceEligibility]).toEqual([[], undefined]);
		});

		it("drops the remembered source for a Siren client without counting", async () => {
			const { resolve, checked } = resolverFor(true);

			const context = await resolve({ query: { queue: WORK.slug }, headers: { cookie: "hutch_sid=session-1" } }, READER, undefined, true);

			expect([checked, context.sourceEligibility, context.state.managedSource]).toEqual([[], undefined, undefined]);
		});
	});
});

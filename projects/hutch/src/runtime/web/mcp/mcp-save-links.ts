import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { newSaveAttemptId, type SaveableUrl, type withNewSavePreparation } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import type { initSaveArticleFromUrl } from "@packages/save-article";
import type { AppDependencies } from "../../server";
import { type ClaimDailySaves, committedSaveNotice, saveGrantedPages } from "../pages/readlist/daily-save-allowance";
import type { initResolveMcpSaveProvenance } from "../shared/save-provenance";
import type { McpServerDeps, SaveLinkOutcome } from "./mcp-ports.types";
import type { initResolveSaveAccess } from "./save-access";

type SaveArticleFromUrl = ReturnType<typeof initSaveArticleFromUrl>;

interface CheckedLink {
	readonly sent: string;
	readonly url: SaveableUrl;
	readonly freshness: Parameters<SaveArticleFromUrl>[0]["freshness"];
	readonly address: string;
}

interface AnsweredLinks {
	readonly sent: readonly string[];
	readonly outcome: SaveLinkOutcome;
}

const INVALID_LINK: SaveLinkOutcome = { status: "not_saved", reason: "invalid_link" };
const DAILY_LIMIT: SaveLinkOutcome = { status: "not_saved", reason: "daily_limit" };

function groupByPage(links: readonly CheckedLink[]): readonly (readonly CheckedLink[])[] {
	const pages = new Map<string, readonly CheckedLink[]>();
	for (const link of links) {
		const page = ArticleResourceUniqueId.parse(link.address).value;
		pages.set(page, [...(pages.get(page) ?? []), link]);
	}
	return [...pages.values()];
}

function addressesOf(links: readonly CheckedLink[]): readonly string[] {
	return [...links.map(({ url }) => url), links[0].address];
}

function answerInOrder(urls: readonly string[], answers: readonly AnsweredLinks[]) {
	return urls.map((url, index) => {
		const answer = answers.find(({ sent }) => sent.includes(url));
		assert(answer, "every link sent must have an answer");
		const { sent, outcome } = answer;
		const repeat = urls.slice(0, index).some((earlier) => sent.includes(earlier));
		return { url, repeat, outcome: repeat && "id" in outcome ? { ...outcome, status: "already_saved" as const } : outcome };
	});
}

export function initMcpSaveLinks(
	deps: Pick<AppDependencies, "refreshArticleIfStale" | "findSavedUrls" | "allocateSavedAtSequence" | "recordEngagementActivity" | "logError" | "now"> & {
		resolveSaveAccess: ReturnType<typeof initResolveSaveAccess>;
		claimDailySaves: ClaimDailySaves;
		validateNewSaveUrl: ReturnType<typeof withNewSavePreparation>;
		resolveMcpSaveProvenance: ReturnType<typeof initResolveMcpSaveProvenance>;
		saveArticleFromUrlWithoutActivity: SaveArticleFromUrl;
	},
): McpServerDeps["saveLinks"] {
	function failed(error: unknown): SaveLinkOutcome {
		deps.logError("MCP save_links failed", error instanceof Error ? error : undefined);
		return { status: "failed" };
	}

	async function checkLink(userId: UserId, sent: string): Promise<CheckedLink | AnsweredLinks> {
		try {
			const validation = deps.validateNewSaveUrl(sent);
			if (validation.status === "ERROR") return { sent: [sent], outcome: INVALID_LINK };
			const { url } = validation;
			const freshness = await deps.refreshArticleIfStale({ url, requester: { account: userId } });
			return { sent, url, freshness, address: freshness.action === "unresolved" ? url : freshness.identity.url };
		} catch (error) {
			return { sent: [sent], outcome: failed(error) };
		}
	}

	return async ({ userId, urls, oauthClientId }) => {
		const personalPickAt = deps.now().toISOString();
		const access = await deps.resolveSaveAccess(userId);
		if (!access.allowed) return { ok: false, message: access.message };

		const checked = await Promise.all([...new Set(urls)].map((sent) => checkLink(userId, sent)));
		const unusable = checked.flatMap((link) => ("outcome" in link ? [link] : []));
		const pages = groupByPage(checked.flatMap((link) => ("outcome" in link ? [] : [link])));

		const held = new Set(await deps.findSavedUrls({ userId, urls: pages.flatMap(addressesOf) }));
		const requests = pages.map((links) => {
			const [{ url, freshness, address }] = links;
			const heldAddress = addressesOf(links).find((candidate) => held.has(candidate));
			return { sent: links.map((link) => link.sent), url, freshness, wasHeld: heldAddress !== undefined, claimed: heldAddress ?? address };
		});
		const claim = await deps.claimDailySaves({ userId, urls: requests.map(({ claimed }) => claimed) });
		const granted = requests.filter(({ claimed }) => claim.granted.includes(claimed));
		const refused = requests.filter(({ claimed }) => claim.refused.includes(claimed));

		async function writeGranted(): Promise<AnsweredLinks[]> {
			if (granted.length === 0) return [];
			const provenance = await deps.resolveMcpSaveProvenance(oauthClientId);
			const savedAts = await deps.allocateSavedAtSequence({ userId, count: granted.length });
			return saveGrantedPages(claim, granted, async ({ sent, url, freshness, wasHeld, claimed }, index) => {
				try {
					const { saved, createdUserArticle } = await deps.saveArticleFromUrlWithoutActivity({
						dailySaveCharge: claim.charges?.get(claimed),
						saveAttemptId: newSaveAttemptId(),
						userId,
						url,
						freshness,
						provenance,
						personalPickAt,
						saveTrigger: "manual",
						savedAt: savedAts[granted.length - 1 - index],
					});
					const status = wasHeld || !createdUserArticle ? "already_saved" : "saved";
					return { sent, outcome: { status, id: saved.id.value, title: saved.metadata.title } };
				} catch (error) {
					return { sent, outcome: error instanceof DailySaveLimitExceeded ? DAILY_LIMIT : failed(error) };
				}
			});
		}

		const written = await writeGranted();
		if (written.some(({ outcome }) => "id" in outcome)) {
			await deps.recordEngagementActivity({ userId, kind: "personal-save", at: deps.now() });
		}

		const notice = committedSaveNotice(claim, written.filter(({ outcome }) => outcome.status === "saved").length);
		return {
			ok: true,
			links: answerInOrder(urls, [...unusable, ...refused.map(({ sent }) => ({ sent, outcome: DAILY_LIMIT })), ...written]),
			...(notice && { notice }),
		};
	};
}

import { toEventInstant } from "@packages/domain/event-envelope";
import { ReaderArticleHashId, SaveAttemptIdSchema, readlistFilterOf, resolveArticleDiscovery } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, HAND_PICKED_SCOPE, type ReadlistSlug } from "@packages/domain/readlist";
import { computeVerificationStatus } from "@packages/domain/user";
import type { FindUserById } from "@packages/provider-contracts/auth";
import type { PublishLinkDequeued, PublishLinkQueued } from "@packages/provider-contracts/events";
import type { UserId } from "@packages/domain/user";
import type { SavedArticle } from "@packages/domain/article";
import type { ChangePersonalPick, FindArticleById, FindReadlistArticleById, FindReadlistArticles, AssignSavedArticleToReadlist, FindArticlesByUser, FindReadlistRemoval, ListReadlistDefinitions, ListUserSavesForUrl, UpdateArticleStatus } from "@packages/provider-contracts/article-store";
import type { BulkArticleOperations } from "../web/pages/readlist/bulk-articles.page";
import { newsletterSourceStore, type NewsletterSourceDependencies } from "../web/pages/readlist/newsletter-source";
import { BULK_CHUNK_SIZE, BULK_RETENTION_SECONDS, namedOrigin, selectedSenders, selectionTarget, type BulkSelection, type SelectionTarget } from "./selection";
import { initInMemoryBulkSelections } from "./selection-store";

export function initLocalBulkOperations(deps: NewsletterSourceDependencies & {
	articles: {
		findArticlesByUser: FindArticlesByUser;
		findReadlistArticles: FindReadlistArticles;
		findReadlistArticleById: FindReadlistArticleById;
		setReadlistArticleStatus(params: { id: ReaderArticleHashId; userId: UserId; readlist: ReadlistSlug; status: "read" }): Promise<void>;
		findReadlistRemoval: FindReadlistRemoval;
		listReadlistDefinitions: ListReadlistDefinitions;
		assignSavedArticleToReadlist: AssignSavedArticleToReadlist;
		updateArticleStatus: UpdateArticleStatus;
		changePersonalPick: ChangePersonalPick;
		listUserSavesForUrl: ListUserSavesForUrl;
		holdBulkArticle(userId: UserId, url: string, now: Date, readlist?: ReadlistSlug): (() => boolean) | undefined;
		markReadEverywhereForBulk(params: { userId: UserId; url: string; at: Date; readlist?: ReadlistSlug; isSelected: (article: SavedArticle) => boolean }): boolean;
	};
	findUserById: FindUserById; now: () => Date;
	publishLinkQueued: PublishLinkQueued; publishLinkDequeued: PublishLinkDequeued;
}): BulkArticleOperations {
	const store = initInMemoryBulkSelections();
	const recovery = new Map<string, { restore: () => boolean; expires: number }>();
	const busy = new Set<string>();
	async function apply(job: BulkSelection, target: SelectionTarget) {
		const { userId, spec: { action } } = job;
		const now = deps.now();
		const user = await deps.findUserById(userId);
		const restoring = job.state === "restoring";
		const handle = JSON.stringify([userId, job.id, target.key]);
		const creates = restoring || action.kind === "file";
		const origin = namedOrigin(job.spec);
		const exists = !origin || (await deps.articles.listReadlistDefinitions(userId)).some(list => list.slug === origin.slug && list.createdAt.toISOString() === origin.createdAt);
		const allowed = exists && user && !user.deletedAt && !user.ageLockedAt && (!creates || user.emailVerified || computeVerificationStatus({ registeredAt: user.registeredAt, now }).state !== "locked");
		if (restoring) {
			const held = recovery.get(handle);
			if (!held) return;
			recovery.delete(handle);
			job.restorable--;
			if (allowed && held.expires > now.getTime() && held.restore()) {
				await deps.publishLinkQueued({ userId, url: target.url });
				job.restoredCount++;
			} else job.skipped++;
			return;
		}
		const id = ReaderArticleHashId.fromResourceUniqueId(target.key);
		const article = origin ? await deps.articles.findReadlistArticleById({ userId, id, readlist: origin.slug }) : await deps.findArticleById(id, userId);
		if (!allowed || !article || selectionTarget(article).version !== target.version) { job.skipped++; return; }
		switch (action.kind) {
		case "file": {
			const removedAt = await deps.articles.findReadlistRemoval({ userId, readlist: action.destination, url: target.url });
			if (removedAt && removedAt >= toEventInstant(new Date(job.createdAt))) { job.skipped++; return; }
			const exists = (await deps.articles.listReadlistDefinitions(userId)).some(list => list.slug === action.destination && list.createdAt.toISOString() === action.createdAt);
			if (!exists || !(await deps.articles.assignSavedArticleToReadlist({ userId, readlist: action.destination, from: origin?.slug ?? DEFAULT_READLIST_SLUG, url: target.url, savedAt: now })).assigned) { job.skipped++; return; }
			break;
		}
		case "pick": {
			const request = { requestedAt: now.toISOString(), attemptId: SaveAttemptIdSchema.parse(job.id), observedDecision: article.personalDecision ?? null };
			if (article.personalPickedAt || await deps.articles.changePersonalPick({ userId, url: target.url, picked: true, request }) !== "updated") { job.skipped++; return; }
			break;
		}
		case "read":
			if (origin && article.status === "unread") {
				await deps.articles.setReadlistArticleStatus({ userId, id, status: "read", readlist: origin.slug });
				break;
			}
			if (article.status !== "unread" || !await deps.articles.updateArticleStatus(id, userId, "read")) { job.skipped++; return; }
			break;
		case "read-everywhere":
			if (!deps.articles.markReadEverywhereForBulk({ userId, url: target.url, at: now, readlist: origin?.slug, isSelected: current => selectionTarget(current).version === target.version })) { job.skipped++; return; }
			break;
		case "remove": {
			const restore = deps.articles.holdBulkArticle(userId, target.url, now, job.spec.origin?.slug);
			if (!restore) { job.skipped++; return; }
			recovery.set(handle, { restore, expires: now.getTime() + BULK_RETENTION_SECONDS * 1000 });
			job.restorable++;
			if (!(await deps.articles.listUserSavesForUrl({ userId, url: target.url })).length) await deps.publishLinkDequeued({ userId, url: target.url });
			break;
		}
		}
		job.completed++;
	}
	return { store, async dispatch({ userId, id, generation, intent }) {
		const job = await store.get(userId, id);
		if (!job || busy.has(id) || generation !== job.generation || job.expiresAt <= Math.floor(deps.now().getTime() / 1000)) return;
		busy.add(id);
		try {
			if (intent === "confirm") await store.confirm(job, deps.now());
			if (intent === "restore") await store.restore(job, deps.now());
			if (intent === "retry") await store.retry(job);
			let current = await store.get(userId, id);
			if (!current) return;
			if (current.state === "preparing") {
				const spec = current.spec;
				const origin = namedOrigin(spec);
				const findArticleById: FindArticleById = origin ? (id, userId) => deps.articles.findReadlistArticleById({ userId, id, readlist: origin.slug }) : deps.findArticleById;
				const list: FindArticlesByUser = spec.source === "sender" ? newsletterSourceStore({ ...deps, findArticleById }, selectedSenders(spec)).findArticlesByUser
					: origin ? query => deps.articles.findReadlistArticles({ ...query, readlist: origin.slug }) : deps.articles.findArticlesByUser;
				const discovery = spec.discovery && resolveArticleDiscovery({ ...readlistFilterOf(spec.discovery), q: spec.discovery.q, now: new Date(current.createdAt) });
				let page = current.cursor ? Number(current.cursor) : 1;
				while (current?.state === "preparing") {
					const rows = await list({ userId, status: spec.status, page, pageSize: BULK_CHUNK_SIZE, order: spec.order,
						discovery, personalScope: spec.source === "picked" && !origin ? "picked" : undefined, managedOrigin: spec.source === "unknown" || spec.source === "bulk" ? spec.source : undefined });
					const targets = [];
					for (const article of rows.articles) {
						if (article.savedAt.toISOString() > job.createdAt) continue;
						const pick = origin && (spec.source === "picked" || spec.source === "sender") ? (await deps.findArticleById(article.id, userId))?.personalPickedAt : article.personalPickedAt;
						if ((spec.source === "picked" || spec.origin?.slug === HAND_PICKED_SCOPE) && (!pick || pick.toISOString() >= job.createdAt)) continue;
						targets.push({ ...selectionTarget(article), ...(pick ? { picked: true } : {}) });
					}
					const accepted = await store.append(current, targets, rows.hasMore ? String(++page) : undefined, deps.now());
					if (!accepted) return;
					current = await store.get(userId, id);
				}
			} else if (current.state === "running" || current.state === "restoring") {
				const progress = { ...current };
				for (const target of store.listTargets(current)) await apply(progress, target);
				store.checkpoint({ ...progress, generation: progress.generation + 1, state: current.state === "restoring" ? "restored" : "completed" });
			}
		} finally { busy.delete(id); }
	} };
}

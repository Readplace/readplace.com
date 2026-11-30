import {
	type InboxEmailLinkStore,
	type InboxEmailLinksMeta,
	type InboxReadlistOutcome,
	type PreviewAttemptResult,
	PreviewAttemptGenerationSchema,
	type StoredInboxEmailLink,
} from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";

function settledPreview(existing: StoredInboxEmailLink, result: PreviewAttemptResult): StoredInboxEmailLink {
	if (result.kind === "unavailable") return existing;
	const withDestination = result.destination === undefined ? existing : { ...existing, resolvedUrl: result.destination };
	if (result.metadata === undefined) return withDestination;
	return {
		...withDestination,
		status: "crawled",
		title: result.metadata.title,
		excerpt: result.metadata.excerpt,
		siteName: result.metadata.siteName,
		imageUrl: result.metadata.imageUrl,
		failureReason: undefined,
	};
}

export function initInMemoryInboxEmailLink(): InboxEmailLinkStore {
	const links = new Map<string, StoredInboxEmailLink>();
	const startedBy = new Map<string, string>();
	const metas = new Map<string, InboxEmailLinksMeta>();
	const outcomes = new Map<string, Map<string, InboxReadlistOutcome>>();
	const groupKey = (input: { userId: UserId; receivedAtMessageId: string }) =>
		`${input.userId}#${input.receivedAtMessageId}`;
	const linkKey = (group: string, ordinal: string) => `${group}#${ordinal}`;

	const deleteLinksByEmail = async ({
		userId,
		receivedAtMessageId,
	}: {
		userId: UserId;
		receivedAtMessageId: string;
	}): Promise<void> => {
		const group = groupKey({ userId, receivedAtMessageId });
		for (const [key, link] of links) {
			if (groupKey(link) === group) links.delete(key);
		}
		metas.delete(group);
		outcomes.delete(group);
	};

	return {
		putLink: async (link) => {
			const key = linkKey(groupKey(link), link.ordinal);
			if (links.has(key)) return "duplicate";
			links.set(key, { ...link, previewAttempt: undefined });
			return "stored";
		},
		setLinkOutcome: async ({
			userId,
			receivedAtMessageId,
			ordinal,
			outcome,
		}) => {
			const key = linkKey(groupKey({ userId, receivedAtMessageId }), ordinal);
			const existing = links.get(key);
			if (existing === undefined || existing.previewAttempt !== undefined) return "superseded";
			links.set(
				key,
				outcome.status === "crawled"
					? {
							...existing,
							status: "crawled",
							title: outcome.title,
							excerpt: outcome.excerpt,
							siteName: outcome.siteName,
							imageUrl: outcome.imageUrl,
							resolvedUrl: outcome.resolvedUrl,
							failureReason: undefined,
							skipReason: undefined,
						}
					: {
							...existing,
							status: "failed",
							failureReason: outcome.failureReason,
							title: undefined,
							excerpt: undefined,
							siteName: undefined,
							imageUrl: undefined,
							resolvedUrl: outcome.resolvedUrl,
							skipReason: undefined,
						},
			);
			return "stored";
		},
		failPendingLink: async ({
			userId,
			receivedAtMessageId,
			ordinal,
			failureReason,
		}) => {
			const key = linkKey(groupKey({ userId, receivedAtMessageId }), ordinal);
			const existing = links.get(key);
			if (existing === undefined || existing.status !== "pending" || existing.previewAttempt !== undefined)
				return "already-terminal";
			links.set(key, {
				...existing,
				status: "failed",
				failureReason,
				title: undefined,
				excerpt: undefined,
				siteName: undefined,
				imageUrl: undefined,
				resolvedUrl: undefined,
				skipReason: undefined,
			});
			return "failed";
		},
		putLinksMeta: async ({ userId, receivedAtMessageId, meta }) => {
			const group = groupKey({ userId, receivedAtMessageId });
			const existingMeta = metas.get(group);
			const window = meta.extractionWindow;
			if (window && (existingMeta?.extractionWindow?.end ?? 0) !== window.start) return;
			metas.set(group, {
				...existingMeta,
				...(window && { extractionWindow: window }),
				truncated: meta.truncated,
				extractionFailed: meta.extractionFailed,
				...((existingMeta?.selectedReadlists ?? meta.selectedReadlists) ===
				undefined
					? {}
					: {
							selectedReadlists:
								existingMeta?.selectedReadlists ?? meta.selectedReadlists,
						}),
				...((existingMeta?.eligibleArticleCount ?? meta.eligibleArticleCount) === undefined ? {} : { eligibleArticleCount: window && window.start > 0 ? (existingMeta?.eligibleArticleCount ?? 0) + (meta.eligibleArticleCount ?? 0) : existingMeta?.eligibleArticleCount ?? meta.eligibleArticleCount }),
				...((existingMeta?.savesHeld ?? meta.savesHeld) === undefined ? {} : { savesHeld: existingMeta?.savesHeld ?? meta.savesHeld }),
				...((existingMeta?.issueSave ?? meta.issueSave) === undefined ? {} : { issueSave: existingMeta?.issueSave ?? meta.issueSave }),
			});
		},
		markWindowDispatched: async (input) => {
			const meta = metas.get(groupKey(input));
			if (meta?.extractionWindow?.end === input.end) meta.dispatchedThrough = input.end;
		},
		markLinksExtractionFailed: async ({ userId, receivedAtMessageId }) => {
			const group = groupKey({ userId, receivedAtMessageId });
			if (metas.has(group)) return "superseded";
			metas.set(group, {
				truncated: false,
				extractionFailed: true,
			});
			return "stored";
		},
		rescueSkippedLink: async ({ userId, receivedAtMessageId, ordinal }) => {
			const key = linkKey(groupKey({ userId, receivedAtMessageId }), ordinal);
			const existing = links.get(key);
			if (existing === undefined || existing.status !== "skipped")
				return "not-skipped";
			links.set(key, { ...existing, status: "pending", skipReason: undefined });
			return "rescued";
		},
		addEligibleArticle: async (input) => {
			const group = groupKey(input);
			const meta = metas.get(group);
			if (meta?.selectedReadlists === undefined) return;
			metas.set(group, {
				...meta,
				eligibleArticleCount: (meta.eligibleArticleCount ?? 0) + 1,
			});
		},
		mergeReadlistOutcomeFit: async ({
			userId,
			receivedAtMessageId,
			readlist,
			entry,
			startIndex,
		}) => {
			const group = groupKey({ userId, receivedAtMessageId });
			const results = outcomes.get(group);
			const key = startIndex === undefined ? readlist : `${readlist}#${startIndex}`;
			const stored = results?.get(key);
			if (results === undefined || stored?.decision !== "filtered")
				return "not-filtered";
			if (stored.fit.some((fit) => fit.ordinal === entry.ordinal))
				return "already-decided";
			results.set(key, { ...stored, fit: [...stored.fit, entry] });
			return "merged";
		},
		putReadlistOutcome: async ({ userId, receivedAtMessageId, outcome }) => {
			const group = groupKey({ userId, receivedAtMessageId });
			const results =
				outcomes.get(group) ?? new Map<string, InboxReadlistOutcome>();
			const key = outcome.startIndex === undefined ? outcome.readlist : `${outcome.readlist}#${outcome.startIndex}`;
			const stored = results.get(key);
			if (stored !== undefined && stored.decision !== "failed") return "duplicate";
			results.set(key, outcome);
			outcomes.set(group, results);
			return "stored";
		},
		listLinksByEmail: async ({ userId, receivedAtMessageId }) => {
			const group = groupKey({ userId, receivedAtMessageId });
			const list = [...links.values()]
				.filter((link) => groupKey(link) === group)
				.sort((a, b) => (a.ordinal < b.ordinal ? -1 : 1));
			const meta = metas.get(group);
			return {
				links: list,
				meta:
					meta?.selectedReadlists === undefined
						? meta
						: {
								...meta,
								readlistOutcomes: [...(outcomes.get(group)?.values() ?? [])],
							},
			};
		},
		getLink: async ({ userId, receivedAtMessageId, ordinal }) =>
			links.get(linkKey(groupKey({ userId, receivedAtMessageId }), ordinal)),
		listLinksPage: async ({ userId, receivedAtMessageId, after, limit }) => {
			const group = groupKey({ userId, receivedAtMessageId });
			const ordered = [...links.values()]
				.filter((link) => groupKey(link) === group && (after === undefined || link.ordinal > after))
				.sort((a, b) => (a.ordinal < b.ordinal ? -1 : 1));
			const page = ordered.slice(0, limit);
			return { links: page, next: ordered.length > limit ? page[page.length - 1].ordinal : undefined };
		},
		claimLinkPreviewAttempt: async (input) => {
			const key = linkKey(groupKey(input), input.ordinal);
			const existing = links.get(key);
			if (existing === undefined || existing.status !== input.expectedStatus) return { kind: "lost" };
			const attempt = existing.previewAttempt;
			if ((attempt?.generation ?? 0) !== input.expectedGeneration) return { kind: "lost" };
			const reclaimable =
				attempt === undefined ||
				(attempt.state === "in-flight" ? attempt.leaseUntil < input.claimedAt : (attempt.settledAt ?? attempt.claimedAt) < input.cooldownCutoff);
			if (!reclaimable) return { kind: "lost" };
			const generation = PreviewAttemptGenerationSchema.parse(input.expectedGeneration + 1);
			startedBy.delete(key);
			links.set(key, {
				...existing,
				previewAttempt: {
					generation,
					attemptId: input.attemptId,
					sweepId: input.sweepId,
					state: "in-flight",
					claimedAt: input.claimedAt,
					leaseUntil: input.leaseUntil,
					settledAt: undefined,
					outcome: undefined,
				},
			});
			return { kind: "claimed", generation };
		},
		startLinkPreviewAttempt: async ({ attempt, messageId }) => {
			const key = linkKey(groupKey(attempt), attempt.ordinal);
			const current = links.get(key)?.previewAttempt;
			const owner = startedBy.get(key);
			if (
				current?.state !== "in-flight" ||
				current.generation !== attempt.generation ||
				current.attemptId !== attempt.attemptId ||
				(owner !== undefined && owner !== messageId)
			)
				return "taken";
			startedBy.set(key, messageId);
			return "started";
		},
		settleLinkPreviewAttempt: async ({ attempt, settledAt, result }) => {
			const key = linkKey(groupKey(attempt), attempt.ordinal);
			const existing = links.get(key);
			const current = existing?.previewAttempt;
			if (
				existing === undefined ||
				current === undefined ||
				current.state !== "in-flight" ||
				current.generation !== attempt.generation ||
				current.attemptId !== attempt.attemptId
			)
				return "superseded";
			links.set(key, {
				...settledPreview(existing, result),
				previewAttempt: { ...current, state: "settled", settledAt, outcome: result.kind === "resolved" ? "resolved" : result.outcome },
			});
			return "settled";
		},
		findLinksMeta: async (input) => metas.get(groupKey(input)),
		deleteAllLinksByUserId: async (userId, receivedAtMessageIds) => {
			for (const receivedAtMessageId of receivedAtMessageIds) {
				await deleteLinksByEmail({ userId, receivedAtMessageId });
			}
		},
	};
}

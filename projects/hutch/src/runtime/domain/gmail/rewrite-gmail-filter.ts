import type {
	ForwardableSender,
	GmailConnectionStore,
	GmailFilterError,
	GmailMappingStore,
} from "@packages/domain/gmail";
import { buildForwardingFilterQuery } from "@packages/domain/gmail";
import type { InboxAddressStore } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import type { GmailApiFailure, GmailFilter, GmailFilters } from "@packages/provider-contracts/gmail-filters";
import type { Logger } from "@packages/logger";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchStored } from "@packages/translations/hutch-stored";

const { t } = translator(hutchStored, DEFAULT_LOCALE);

export type RewriteGmailFilterOutcome =
	| { ok: true; filterCount: number; senderCount: number }
	| { ok: false; reason: "not-connected" }
	| { ok: false; reason: "not-confirmed" }
	| { ok: false; reason: "reauth-required" }
	| {
			ok: false;
			reason: "query-too-long";
			forwardTo: string;
			senderCount: number;
			senderCapacity: number;
		}
	| { ok: false; reason: "rejected"; message: string }
	| { ok: false; reason: "unavailable"; status: number };

type GroupApiFailure =
	| { ok: false; reason: "reauth-required" }
	| {
			ok: false;
			reason: "query-too-long";
			forwardTo: string;
			senderCount: number;
			senderCapacity: number;
		}
	| { ok: false; reason: "rejected"; message: string }
	| { ok: false; reason: "unavailable"; status: number };

type GroupOutcome = { ok: true; filterCount: 0 | 1; senderCount: number } | GroupApiFailure;

type RecordableFailure = Extract<GroupApiFailure, { reason: "query-too-long" | "rejected" }>;

export type RewriteGmailFilter = (input: {
	userId: UserId;
}) => Promise<RewriteGmailFilterOutcome>;

export function initRewriteGmailFilter(deps: {
	filters: GmailFilters;
	connections: GmailConnectionStore;
	mappings: Pick<GmailMappingStore, "listMappings">;
	addresses: InboxAddressStore;
	now: () => Date;
	logger: Logger;
}): RewriteGmailFilter {
	const { filters, connections, mappings, addresses, now, logger } = deps;

	function surfaceApiFailure(userId: UserId, failure: GmailApiFailure): Promise<GroupApiFailure> {
		if (failure.reason === "unavailable") {
			return Promise.resolve({ ok: false, reason: "unavailable", status: failure.status });
		}
		if (failure.reason === "reauth-required") {
			return connections
				.markRevoked({ userId, reason: "invalid-grant" })
				.then(() => ({ ok: false, reason: "reauth-required" }));
		}
		return Promise.resolve({ ok: false, reason: "rejected", message: failure.message });
	}

	async function recordError(input: { userId: UserId; failure: RecordableFailure }) {
		const { userId, failure } = input;
		const { ok: _ok, ...error } = failure;
		const at = now().toISOString();
		const recorded: GmailFilterError = error.reason === "query-too-long"
			? {
				code: error.reason,
				forwardTo: error.forwardTo,
				senderCount: error.senderCount,
				senderCapacity: error.senderCapacity,
				at,
			}
			: { code: error.reason, message: error.message, at };
		await connections.recordFilterError({
			userId,
			error: recorded,
		});
	}

	async function surfaceAndRecordApiFailure(userId: UserId, failure: GmailApiFailure): Promise<GroupApiFailure> {
		const surfaced = await surfaceApiFailure(userId, failure);
		if (surfaced.reason === "rejected") await recordError({ userId, failure: surfaced });
		return surfaced;
	}

	async function reconcileGroup(input: {
		userId: UserId;
		forwardTo: string;
		senders: ForwardableSender[];
		ours: GmailFilter[];
	}): Promise<GroupOutcome> {
		const { userId, forwardTo, senders: groupSenders, ours } = input;
		const built = buildForwardingFilterQuery({ senders: groupSenders });
		if (!built.query.ok) {
			if (built.query.reason === "too-long") {
				return {
					ok: false,
					reason: "query-too-long",
					forwardTo,
					senderCount: built.query.senderCount,
					senderCapacity: built.query.senderCapacity,
				};
			}
			for (const filter of ours) {
				const removed = await filters.deleteFilter({ userId, filterId: filter.id });
				if (!removed.ok) return surfaceApiFailure(userId, removed);
			}
			return { ok: true, filterCount: 0, senderCount: 0 };
		}

		const { query, senders: accepted } = built.query;
		const live = ours.find((filter) => filter.forwardTo === forwardTo && filter.query === query);
		if (live !== undefined && ours.length === 1) {
			return { ok: true, filterCount: 1, senderCount: accepted.length };
		}

		const created = await filters.createForwardingFilter({ userId, query, forwardTo });
		if (!created.ok) return surfaceApiFailure(userId, created);

		const readBack = await filters.getFilter({ userId, filterId: created.value.id });
		if (!readBack.ok) return surfaceApiFailure(userId, readBack);
		if (readBack.value.query !== query) {
			await filters.deleteFilter({ userId, filterId: created.value.id });
			const message = t("gmailFilter.storedDifferentQuery", { query: readBack.value.query ?? t("gmailFilter.noStoredQuery") });
			return { ok: false, reason: "rejected", message };
		}

		for (const filter of ours) {
			const removed = await filters.deleteFilter({ userId, filterId: filter.id });
			if (!removed.ok) return surfaceApiFailure(userId, removed);
			logger.info("[rewrite-gmail-filter] replaced filter", {
				userId,
				removedFilterId: filter.id,
			});
		}
		return { ok: true, filterCount: 1, senderCount: accepted.length };
	}

	return async ({ userId }) => {
		const connection = await connections.findConnectionByUserId(userId);
		if (connection === undefined) return { ok: false, reason: "not-connected" };
		if (connection.revokedAt !== undefined) return { ok: false, reason: "reauth-required" };
		if (connection.forwardingConfirmedAt === undefined) {
			return { ok: false, reason: "not-confirmed" };
		}
		const gateway: string = connection.gatewayAddress;

		const listed = await filters.listFilters({ userId });
		if (!listed.ok) return surfaceAndRecordApiFailure(userId, listed);

		const addressRows = await addresses.listAddressesByUserId(userId);
		const gatewayAddresses = new Set<string>([
			gateway,
			...addressRows.filter((row) => row.purpose === "gmail-forwarding").map((row) => row.address),
		]);
		const ownedIds = listed.value
			.filter((summary) => summary.forwardTo !== undefined && gatewayAddresses.has(summary.forwardTo))
			.map((summary) => summary.id);
		const owned: GmailFilter[] = [];
		for (const filterId of ownedIds) {
			const readBack = await filters.getFilter({ userId, filterId });
			if (!readBack.ok) return surfaceAndRecordApiFailure(userId, readBack);
			owned.push(readBack.value);
		}
		const result = await reconcileGroup({
			userId,
			forwardTo: gateway,
			senders: connection.accountEmail === undefined
				? []
				: (await mappings.listMappings({ userId, accountEmail: connection.accountEmail })).flatMap((mapping) =>
					mapping.addedToFilterAt === undefined ? [] : [mapping.senderEmail],
				),
			ours: owned,
		});
		if (!result.ok) {
			if (result.reason === "unavailable" || result.reason === "reauth-required") return result;
			await recordError({ userId, failure: result });
			return result;
		}
		if (result.filterCount === 0) {
			await connections.clearFilter({ userId });
			return { ok: true, filterCount: 0, senderCount: 0 };
		}
		await connections.recordFilter({
			userId,
			filterCount: result.filterCount,
			filterSenderCount: result.senderCount,
		});
		return result;
	};
}

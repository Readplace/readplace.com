import type { IdentityUnresolvedCause, SaveAttemptId } from "@packages/article-state-types";
import { markCrawlExhausted, type TransitionAndPersist } from "@packages/domain/article-aggregate";
import type { RecordContext } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import type {
	ResolvedSaveIdentity,
	SaveIdentityResult,
	SaveIdentityUnresolvedCause,
} from "@packages/provider-contracts/article-freshness";
import { ClassifiedCrawlError } from "./save-link-work";

export class ArticleIdentityUnresolvedError extends ClassifiedCrawlError {
	readonly identityCause: IdentityUnresolvedCause;
	constructor(params: { url: string; cause: IdentityUnresolvedCause }) {
		super({
			url: params.url,
			message: `article identity unresolved for ${params.url}: ${params.cause}`,
			crawlFailureReason: { kind: "identity-unresolved", cause: params.cause },
		});
		this.name = "ArticleIdentityUnresolvedError";
		this.identityCause = params.cause;
	}
}

export class ArticleIdentityRetryableError extends Error {
	readonly url: string;
	readonly identityCause: IdentityUnresolvedCause;
	constructor(params: { url: string; cause: IdentityUnresolvedCause }) {
		super(`article identity not yet verifiable for ${params.url}: ${params.cause}`);
		this.name = "ArticleIdentityRetryableError";
		this.url = params.url;
		this.identityCause = params.cause;
	}
}

export class ArticleIdentityObsoleteError extends Error {
	readonly url: string;
	constructor(params: { url: string }) {
		super(`article ${params.url} no longer exists`);
		this.name = "ArticleIdentityObsoleteError";
		this.url = params.url;
	}
}

type IdentityPolicy =
	| { kind: "settle"; cause: IdentityUnresolvedCause }
	| { kind: "retry"; cause: IdentityUnresolvedCause }
	| { kind: "acknowledge" };

export const IDENTITY_POLICY_BY_CAUSE = {
	"missing-original-evidence": { kind: "settle", cause: "missing-original-evidence" },
	"invalid-identity": { kind: "settle", cause: "invalid-identity" },
	"resolver-unavailable": { kind: "retry", cause: "resolver-unavailable" },
	"identity-conflict": { kind: "retry", cause: "identity-conflict" },
	"article-missing": { kind: "acknowledge" },
} as const satisfies Record<SaveIdentityUnresolvedCause, IdentityPolicy>;

export function refusalOfUnresolvedIdentity(params: { url: string; cause: SaveIdentityUnresolvedCause }): Error {
	const policy: IdentityPolicy = IDENTITY_POLICY_BY_CAUSE[params.cause];
	switch (policy.kind) {
		case "settle":
			return new ArticleIdentityUnresolvedError({ url: params.url, cause: policy.cause });
		case "retry":
			return new ArticleIdentityRetryableError({ url: params.url, cause: policy.cause });
		case "acknowledge":
			return new ArticleIdentityObsoleteError({ url: params.url });
	}
}

export function verifiedArticleIdentity(params: { url: string; identity: SaveIdentityResult }): ResolvedSaveIdentity {
	if (params.identity.status === "resolved") return params.identity;
	throw refusalOfUnresolvedIdentity({ url: params.url, cause: params.identity.cause });
}

export function settlesArticleIdentityRefusals<D extends { url: string; saveAttemptId?: SaveAttemptId }>(
	deps: { transitionAndPersist: TransitionAndPersist; logger: Logger; logPrefix: string; maxReceiveCount: number },
	handle: (detail: D, record: RecordContext) => Promise<void>,
): (detail: D, record: RecordContext) => Promise<void> {
	const settle = async (params: { detail: D; record: RecordContext; cause: IdentityUnresolvedCause }) => {
		const { detail, record, cause } = params;
		deps.logger.warn(`${deps.logPrefix} article identity unresolved — settling the attempt`, {
			url: detail.url,
			cause,
			saveAttemptId: detail.saveAttemptId,
			receiveCount: record.receiveCount,
		});
		await deps.transitionAndPersist(markCrawlExhausted, {
			url: detail.url,
			input: {
				reason: { kind: "identity-unresolved", cause },
				receiveCount: record.receiveCount,
				saveAttemptId: detail.saveAttemptId,
			},
		});
	};
	return async (detail, record) => {
		try {
			await handle(detail, record);
		} catch (error) {
			if (error instanceof ArticleIdentityObsoleteError) {
				deps.logger.info(`${deps.logPrefix} article no longer exists — acknowledging obsolete work`, { url: detail.url });
				return;
			}
			if (error instanceof ArticleIdentityUnresolvedError) {
				await settle({ detail, record, cause: error.identityCause });
				return;
			}
			if (error instanceof ArticleIdentityRetryableError && record.receiveCount >= deps.maxReceiveCount) {
				await settle({ detail, record, cause: error.identityCause });
				return;
			}
			throw error;
		}
	};
}

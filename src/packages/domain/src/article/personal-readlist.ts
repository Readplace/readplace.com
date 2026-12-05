import type { UserId } from "../user";
import type { ArticleStatus } from "./article.types";
import type { SaveAttemptId } from "./article.schema";
import type { ReaderArticleHashId } from "./reader-article-hash-id";

export type PersonalReadlist = "picked" | "uncertain";

export interface PersonalPickRequest {
	requestedAt: string;
	attemptId: SaveAttemptId;
	observedDecision?: string | null;
}

export function personalDecisionKey(request: PersonalPickRequest): string {
	return `${new Date(request.requestedAt).toISOString()}#${request.attemptId}`;
}

export function personalReadlistPartition(userId: UserId, scope: PersonalReadlist, status: ArticleStatus): string {
	return `${userId}#${scope}#${status}`;
}

export function personalReadlistOrder(instant: string, articleId: ReaderArticleHashId): string {
	return `${new Date(instant).toISOString()}#${articleId.value}`;
}

export function nextPersonalDecision(input: {
	request: PersonalPickRequest; latest: string | undefined; currentlyPicked: boolean; picked: boolean;
}): string | undefined {
	const { request, latest, currentlyPicked, picked } = input;
	const incoming = personalDecisionKey(request);
	if (request.observedDecision !== undefined && request.observedDecision !== (latest ?? null)) return undefined;
	if (!latest) return incoming;
	if (request.observedDecision === undefined) return incoming > latest && (!picked || currentlyPicked) ? incoming : undefined;
	if (latest === incoming || latest.endsWith(`#${request.attemptId}`)) return undefined;
	if (incoming > latest) return incoming;
	const previousTime = new Date(latest.split("#")[0]).getTime();
	return Number.isFinite(previousTime) ? personalDecisionKey({ ...request, requestedAt: new Date(previousTime + 1).toISOString() }) : incoming;
}

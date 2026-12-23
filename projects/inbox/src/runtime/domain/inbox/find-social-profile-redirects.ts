import type { FetchRedirectHop } from "@packages/crawl-article";
import { classifyEmailLink, isSocialProfileUrl } from "@packages/domain/inbox";
import type { Logger } from "@packages/logger";

const MAX_HOPS = 5;

export type FindSocialProfileRedirects = (input: {
	urls: string[];
	listUnsubscribeUrls: string[];
}) => Promise<ReadonlySet<string>>;

function redirectTargetOf(response: Response, current: string): string | undefined {
	const location = response.headers.get("location");
	if (response.status < 300 || response.status > 399 || location === null) return undefined;
	return new URL(location, current).href;
}

export function initFindSocialProfileRedirects(deps: {
	fetchRedirectHop: FetchRedirectHop;
	headers: Record<string, string>;
	concurrency: number;
	linkTimeoutMs: number;
	totalTimeoutMs: number;
	logger: Logger;
}): FindSocialProfileRedirects {
	const redirectsToProfile = async (input: {
		url: string;
		listUnsubscribeUrls: string[];
		signal: AbortSignal;
	}): Promise<boolean> => {
		let current = input.url;
		for (let hops = 0; hops < MAX_HOPS; hops += 1) {
			const response = await deps.fetchRedirectHop(current, { headers: deps.headers, signal: input.signal });
			const next = redirectTargetOf(response, current);
			if (next === undefined) return false;
			if (isSocialProfileUrl(next)) return true;
			if (classifyEmailLink({ url: next, listUnsubscribeUrls: input.listUnsubscribeUrls }).action === "skip") return false;
			current = next;
		}
		return false;
	};

	return async ({ urls, listUnsubscribeUrls }) => {
		const deadline = AbortSignal.timeout(deps.totalTimeoutMs);
		const waiting = [...urls];
		const profiles = new Set<string>();
		let failed = 0;
		const resolveWaiting = async () => {
			for (let url = waiting.shift(); url !== undefined; url = waiting.shift()) {
				const signal = AbortSignal.any([deadline, AbortSignal.timeout(deps.linkTimeoutMs)]);
				try {
					if (await redirectsToProfile({ url, listUnsubscribeUrls, signal })) profiles.add(url);
				} catch {
					failed += 1;
				}
			}
		};
		await Promise.all(Array.from({ length: deps.concurrency }, resolveWaiting));
		deps.logger.info("[extract-email-links] image links resolved", {
			links: urls.length,
			profiles: profiles.size,
			failed,
		});
		return profiles;
	};
}

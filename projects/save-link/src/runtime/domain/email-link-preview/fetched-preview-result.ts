import { type PreviewAttemptResult, verifiedPublisherDestination } from "@packages/domain/inbox";

type FetchedPreviewPage = {
	article: { metadata: { title: string; excerpt: string; siteName: string; imageUrl?: string } };
	finalUrl?: string;
	httpStatus?: number;
};

function answeredSuccess(httpStatus: number | undefined): boolean {
	return httpStatus === undefined || (httpStatus >= 200 && httpStatus < 300);
}

export function fetchedPreviewResult(params: { linkUrl: string; fetchUrl: string; fetched: FetchedPreviewPage }): PreviewAttemptResult {
	const { linkUrl, fetchUrl, fetched } = params;
	if (!answeredSuccess(fetched.httpStatus)) return { kind: "unavailable", outcome: "crawl-failed" };
	const { title, excerpt, siteName, imageUrl } = fetched.article.metadata;
	return {
		kind: "resolved",
		destination: verifiedPublisherDestination({ url: linkUrl, finalUrl: fetched.finalUrl ?? fetchUrl }),
		metadata: title.trim() === "" ? undefined : { title, excerpt, siteName, imageUrl },
	};
}

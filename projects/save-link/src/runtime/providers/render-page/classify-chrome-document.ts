import { isPDF } from "@packages/crawl-article";
import { type ClassifyRenderedDocument, classifyRenderedDocument } from "./classify-rendered-document";

const WEB_PROTOCOLS = new Set(["http:", "https:"]);

export const classifyChromeDocument: ClassifyRenderedDocument = (document) => {
	const { httpStatus, headers, finalUrl } = document;
	const classified = classifyRenderedDocument(document);
	if (classified.kind !== "rendered") return classified;
	if (isPDF({ contentType: headers["content-type"] })) return { kind: "failed", detail: "main document is a PDF", httpStatus };
	const { protocol } = new URL(finalUrl);
	if (!WEB_PROTOCOLS.has(protocol)) return { kind: "failed", detail: `Chrome ended on a ${protocol} page`, httpStatus };
	return classified;
};

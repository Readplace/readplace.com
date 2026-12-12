import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import type { MediaKindName } from "@packages/media-contracts";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { UPLOAD_STYLES } from "./upload.styles";

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

const UPLOAD_REVIEW_TEMPLATE = readFileSync(join(__dirname, "upload-review.template.html"), "utf-8");

export type UploadReviewView =
	| { view: "inspecting"; pollUrl: string; checkAgainUrl: string }
	| { view: "overrun"; uploadAgainUrl: string }
	| { view: "review"; title: string; authors: string; sectionTitles: readonly string[]; commitUrl: string }
	| {
			view: "timed-review";
			heading: string;
			transcriptMinutes: number;
			allowanceMinutes: number;
			commitUrl: string;
		}
	| { view: "too-long"; notice: string; uploadAgainUrl: string }
	| { view: "rejected"; notice: string; uploadAgainUrl: string };

const REVIEW_COPY: Record<MediaKindName, { heading: string; description: string }> = {
	book: {
		heading: t("upload.heading", { kinds: t("upload.kinds.book.noun") }),
		description: t("uploadPage.review.meta.description.book"),
	},
	audio: {
		heading: t("upload.heading", { kinds: t("upload.kinds.audio.noun") }),
		description: t("uploadPage.review.meta.description.audio"),
	},
	video: {
		heading: t("upload.heading", { kinds: t("upload.kinds.video.noun") }),
		description: t("uploadPage.review.meta.description.video"),
	},
};

export function UploadReviewPage(params: {
	state: UploadReviewView;
	uploadId: string;
	media: MediaKindName;
}): PageBody {
	const { state } = params;
	const copy = REVIEW_COPY[params.media];
	return {
		seo: {
			canonicalUrl: `/upload/${params.uploadId}`,
			title: t("uploadPage.review.meta.title", { heading: copy.heading }),
			description: copy.description,
			robots: "noindex, nofollow",
		},
		styles: UPLOAD_STYLES,
		bodyClass: "page-upload",
		content: { html: render(UPLOAD_REVIEW_TEMPLATE, { heading: copy.heading, [state.view.replace("-", "_")]: state }) },
	};
}

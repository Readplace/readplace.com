import { hutchReader } from "@packages/translations/hutch-reader";
import { readerTranslator } from "@packages/translations/reader-locale";
import type { OsFamily } from "@packages/web-analytics";

const { t } = readerTranslator(hutchReader);

export const EPUB_GUIDE_CONTENT = "epub-guide-kindle-kobo";

export const KINDLE_GUIDE_PATH = "/blog/read-your-saved-articles-on-a-kindle-or-kobo";

export type EpubGuidePlatform = "windows" | "linux" | "chromeos";

interface EpubGuideCopy {
	title: string;
	body: string;
	readerApp: { sentence: string; label: string; href: string };
}

export interface EpubDownloadGuide extends EpubGuideCopy {
	downloadHref: string;
	learnMoreHref: string;
}

const GUIDED_OS: Partial<Record<OsFamily, EpubGuidePlatform>> = {
	windows: "windows",
	linux: "linux",
	chromeos: "chromeos",
};

function guideCopy(): Record<EpubGuidePlatform, EpubGuideCopy> {
	return {
		windows: {
			title: t("articleBody.epubGuide.windows.title"),
			body: t("articleBody.epubGuide.windows.body"),
			readerApp: {
				sentence: t("articleBody.epubGuide.windows.readerApp.sentence"),
				label: t("articleBody.epubGuide.windows.readerApp.label"),
				href: "https://apps.microsoft.com/detail/9NFZP1G7M2SC",
			},
		},
		linux: {
			title: t("articleBody.epubGuide.linux.title"),
			body: t("articleBody.epubGuide.linux.body"),
			readerApp: {
				sentence: t("articleBody.epubGuide.linux.readerApp.sentence"),
				label: t("articleBody.epubGuide.linux.readerApp.label"),
				href: "https://flathub.org/apps/com.github.johnfactotum.Foliate",
			},
		},
		chromeos: {
			title: t("articleBody.epubGuide.chromeos.title"),
			body: t("articleBody.epubGuide.chromeos.body"),
			readerApp: {
				sentence: t("articleBody.epubGuide.chromeos.readerApp.sentence"),
				label: t("articleBody.epubGuide.chromeos.readerApp.label"),
				href: "https://play.google.com/books",
			},
		},
	};
}

export function epubDownloadGuideFor(input: {
	osFamily: OsFamily;
	downloadHref: string;
	learnMoreHref: string;
}): EpubDownloadGuide | undefined {
	const platform = GUIDED_OS[input.osFamily];
	if (platform === undefined) return undefined;
	return {
		...guideCopy()[platform],
		downloadHref: input.downloadHref,
		learnMoreHref: input.learnMoreHref,
	};
}

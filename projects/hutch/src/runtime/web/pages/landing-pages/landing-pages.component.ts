import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APPLE_ITUNES_APP_META } from "@packages/supported-clients";
import { render, trackedGetForm } from "@packages/web-shell";
import type { BannerState, PageBody } from "@packages/web-shell";

import { renderEpubFormFragments } from "../view/epub-status/epub-status.component";
import { EPUB_FORM_SCRIPT } from "./epub-form/epub-form.component";
import { EPUB_FORM_STEP_PATH } from "./epub-form-step/epub-form-step-tracking";
import { landingPageLastModified } from "./landing-pages.copy";
import { LANDING_PAGE_CONTENT } from "./landing-pages.content";
import { LANDING_PAGE_STYLES } from "./landing-pages.styles";
import type {
	LandingPageAction,
	LandingPageActionEnhancement,
	LandingPageActionInput,
	LandingPageActionSample,
	LandingPageProof,
	LandingPageSlug,
} from "./landing-pages.types";

const TEMPLATE = readFileSync(join(__dirname, "landing-pages.template.html"), "utf-8");

const ORIGIN = "https://readplace.com";

type ActionStyle = "btn--on-dark" | "btn--on-dark-ghost" | "btn--primary" | "btn--secondary";

type EnhancedForm = "hero" | "close";

interface RenderedFragments {
	readonly startingHtml: string;
	readonly failedHtml: string;
}

interface RenderedSample extends RenderedFragments, LandingPageActionSample {
	readonly action: string;
	readonly hiddenParams: readonly { name: string; value: string }[];
}

interface RenderedEnhancement extends RenderedFragments {
	readonly statusPath: string;
	readonly stepPath: string;
	readonly form: EnhancedForm;
	readonly sample?: RenderedSample;
}

interface RenderedAction {
	readonly key: string;
	readonly enhance?: RenderedEnhancement;
	readonly label: string;
	readonly action: string;
	readonly hiddenParams: readonly { name: string; value: string }[];
	readonly cssClass: ActionStyle;
	readonly formClass: "lp-action" | "lp-action lp-action--field";
	readonly input?: LandingPageActionInput;
}

interface RenderedStep {
	readonly ordinal: number;
	readonly heading: string;
	readonly body: string;
}

function renderSample(sample: LandingPageActionSample, placement: { source: string; href: string }): RenderedSample {
	const form = trackedGetForm(placement.href, { source: placement.source, content: sample.key });
	return { ...sample, ...renderEpubFormFragments("sample"), action: form.action, hiddenParams: form.fields };
}

function renderEnhancement(
	enhance: LandingPageActionEnhancement,
	placement: { source: string; href: string; form: EnhancedForm },
): RenderedEnhancement {
	return {
		...renderEpubFormFragments(placement.form),
		statusPath: enhance.statusPath,
		stepPath: EPUB_FORM_STEP_PATH,
		form: placement.form,
		sample: enhance.sample && placement.form === "hero" ? renderSample(enhance.sample, placement) : undefined,
	};
}

/**
 * A GET form, not an anchor, so a CTA that needs a field (paste a PDF link) and
 * one that does not share a single item shape. Browsers discard an action URL's
 * query string on GET submit, so the internal-click UTM params ride as hidden
 * inputs rather than staying on the href.
 */
function renderAction(
	action: LandingPageAction,
	placement: { source: string; form?: EnhancedForm },
	cssClass: ActionStyle,
): RenderedAction {
	const { source } = placement;
	const form = trackedGetForm(action.href, { source, content: action.key });

	return {
		key: action.key,
		label: action.label,
		cssClass,
		input: action.input,
		enhance:
			action.enhance === undefined || placement.form === undefined
				? undefined
				: renderEnhancement(action.enhance, { source, href: action.href, form: placement.form }),
		formClass: action.input ? "lp-action lp-action--field" : "lp-action",
		action: form.action,
		hiddenParams: form.fields,
	};
}

/** The screenshot path is stored bare so one entry works on localhost and behind
 * the CDN; only the render knows which host is serving assets. */
function renderProof(proof: LandingPageProof, staticBaseUrl: string) {
	if (!proof.screenshot) {
		return proof;
	}
	return {
		...proof,
		screenshot: { ...proof.screenshot, src: `${staticBaseUrl}${proof.screenshot.path}` },
	};
}

export function landingBannerState(slug: LandingPageSlug, banner: BannerState): BannerState {
	return LANDING_PAGE_CONTENT[slug].changelogBanner === "hidden" ? { ...banner, changelogBanner: undefined } : banner;
}

export function LandingPage(params: {
	slug: LandingPageSlug;
	measurement?: "first" | "returning";
	staticBaseUrl: string;
}): PageBody {
	const { slug, staticBaseUrl } = params;
	const page = LANDING_PAGE_CONTENT[slug];

	const heroSource = `lp-${slug}-hero`;
	const heroActions: readonly RenderedAction[] = [
		renderAction(page.primaryAction, { source: heroSource, form: "hero" }, "btn--on-dark"),
		...page.secondaryActions.map((action) => renderAction(action, { source: heroSource, form: "hero" }, "btn--on-dark-ghost")),
	];

	const steps: readonly RenderedStep[] = page.steps.map((step, index) => ({
		ordinal: index + 1,
		heading: step.heading,
		body: step.body,
	}));

	const closeSource = `lp-${slug}-close`;
	const closeActions: readonly RenderedAction[] = [
		renderAction(page.primaryAction, { source: closeSource, form: "close" }, "btn--primary"),
		...(page.closeSecondaryAction
			? [renderAction(page.closeSecondaryAction, { source: closeSource, form: "close" }, "btn--secondary")]
			: []),
	];

	const formSection = page.formSection
		? {
				heading: page.formSection.heading,
				body: page.formSection.body,
				action: renderAction(page.formSection.action, { source: `lp-${slug}-form-section` }, "btn--primary"),
			}
		: undefined;

	const content = render(TEMPLATE, {
		...page,
		reportLanding: params.measurement === "first",
		returning: params.measurement === "returning",
		formSection,
		proof: renderProof(page.proof, staticBaseUrl),
		heroActions,
		steps,
		closeActions,
	});

	return {
		seo: {
			title: page.title,
			description: page.description,
			canonicalUrl: `/${slug}`,
			robots: "index, follow",
			appleItunesApp: APPLE_ITUNES_APP_META,
			keywords: page.keywords,
			ogType: "website",
			ogImage: `${staticBaseUrl}/og-image-1200x630.png`,
			ogImageType: "image/png",
			ogImageAlt: page.ogImageAlt,
			twitterImage: `${staticBaseUrl}/twitter-card-1200x600.png`,
			author: "Fayner Brack",
			structuredData: [
				{
					"@context": "https://schema.org",
					"@type": "WebPage",
					"@id": `${ORIGIN}/${slug}`,
					name: page.headline,
					url: `${ORIGIN}/${slug}`,
					description: page.description,
					dateModified: landingPageLastModified(page),
					isPartOf: { "@type": "WebSite", name: "Readplace", url: ORIGIN },
					about: { "@id": `${ORIGIN}/#app` },
				},
				{
					"@context": "https://schema.org",
					"@type": "FAQPage",
					mainEntity: page.faq.map((item) => ({
						"@type": "Question",
						name: item.question,
						acceptedAnswer: { "@type": "Answer", text: item.answer },
					})),
				},
			],
		},
		styles: LANDING_PAGE_STYLES,
		scripts: page.primaryAction.enhance ? EPUB_FORM_SCRIPT : undefined,
		/** The hero is the navy gradient, so the header sits on it as the brand
		 * guidelines specify for a landing hero rather than as an opaque bar
		 * stacked above it. */
		headerVariant: "transparent",
		bodyClass: "page-landing",
		content: { html: content },
	};
}

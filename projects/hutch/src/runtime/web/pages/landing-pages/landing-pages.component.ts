import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APPLE_ITUNES_APP_META } from "@packages/supported-clients";
import { render, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import { landingPageLastModified } from "./landing-pages.copy";
import { LANDING_PAGE_CONTENT } from "./landing-pages.content";
import { LANDING_PAGE_STYLES } from "./landing-pages.styles";
import type {
	LandingPageAction,
	LandingPageActionInput,
	LandingPageProof,
	LandingPageSlug,
} from "./landing-pages.types";

const TEMPLATE = readFileSync(join(__dirname, "landing-pages.template.html"), "utf-8");

const ORIGIN = "https://readplace.com";

/** Discarded — only pathname and search are read back off the parsed href. */
const PARSE_ORIGIN = "https://internal.invalid";

type ActionStyle = "btn--on-dark" | "btn--on-dark-ghost" | "btn--primary" | "btn--secondary";

interface HiddenParam {
	readonly name: string;
	readonly value: string;
}

type EnhancedForm = "hero" | "close";

interface RenderedEnhancement {
	readonly statusPath: string;
	readonly form: EnhancedForm;
}

interface RenderedAction {
	readonly key: string;
	readonly enhance?: RenderedEnhancement;
	readonly label: string;
	readonly action: string;
	readonly hiddenParams: readonly HiddenParam[];
	readonly cssClass: ActionStyle;
	readonly formClass: "lp-action" | "lp-action lp-action--field";
	readonly input?: LandingPageActionInput;
}

interface RenderedStep {
	readonly ordinal: number;
	readonly heading: string;
	readonly body: string;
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
	const tracked = new URL(
		withInternalTracking(action.href, { source, content: action.key }),
		PARSE_ORIGIN,
	);

	return {
		key: action.key,
		label: action.label,
		cssClass,
		input: action.input,
		enhance:
			action.enhance === undefined || placement.form === undefined
				? undefined
				: { statusPath: action.enhance.statusPath, form: placement.form },
		formClass: action.input ? "lp-action lp-action--field" : "lp-action",
		action: tracked.pathname,
		hiddenParams: Array.from(tracked.searchParams, ([name, value]) => ({ name, value })),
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

export function LandingPage(params: {
	slug: LandingPageSlug;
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
		/** The hero is the navy gradient, so the header sits on it as the brand
		 * guidelines specify for a landing hero rather than as an opaque bar
		 * stacked above it. */
		headerVariant: "transparent",
		bodyClass: "page-landing",
		content: { html: content },
	};
}

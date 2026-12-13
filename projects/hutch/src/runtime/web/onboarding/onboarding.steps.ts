import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchAuth } from "@packages/translations/hutch-auth";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { createHash } from "node:crypto";
import {
	NEXT_READ_MINIMUM_SAVES,
	hasEnoughSavesForNextRead,
} from "@packages/domain/article";
import { CUSTOM_EMAILS_PATH } from "@packages/domain/inbox";
import type { AdvertisedClientNameInCategory } from "@packages/supported-clients";
import { buildExtensionInstallUrl } from "./extension-install";
import type {
	OnboardingContext,
	OnboardingAction,
	OnboardingStep,
} from "./onboarding.types";
import { buildReadlistUrl, readlistPreferencesPath, READLIST_CREATE_PATH, READLIST_EMAIL_STEP_DONE_PATH, READLIST_GMAIL_STEP_DISMISS_PATH, READLIST_PATH, READLIST_SMART_SECTION_ID } from "../pages/readlist/readlist.url";
import { INTEGRATIONS_PATH } from "../pages/integrations/gmail-connect.url";

const { t } = readerTranslator(hutchReadlist);
const { t: tAuth } = readerTranslator(hutchAuth);

type AdvertisedPlatform = AdvertisedClientNameInCategory<"contentCapture">;

interface StepCopy {
	title: string;
	description: string;
	actions: OnboardingAction[];
}

function installAction(platform: AdvertisedPlatform): OnboardingAction {
	return {
		key: "install",
		method: "GET",
		href: buildExtensionInstallUrl(platform),
		label: tAuth("onboarding.install"),
		variant: "primary",
	};
}

function saveArticleAction(platform: AdvertisedPlatform): OnboardingAction {
	return {
		key: "save-article",
		method: "GET",
		href: buildExtensionInstallUrl(platform),
		label: tAuth("onboarding.saveArticle"),
		variant: "primary",
	};
}

function installBrowserDescription(): string {
	return tAuth("onboarding.installBrowserDescription");
}

function saveBrowserDescription(): string {
	return tAuth("onboarding.saveBrowserDescription");
}

function installCopy(): Record<AdvertisedPlatform, StepCopy> {
	return {
		firefox: {
			title: tAuth("onboarding.installFirefoxTitle"),
			description: installBrowserDescription(),
			actions: [installAction("firefox")],
		},
		chrome: {
			title: tAuth("onboarding.installChromeTitle"),
			description: installBrowserDescription(),
			actions: [installAction("chrome")],
		},
		iphone: {
			title: tAuth("onboarding.installIphoneTitle"),
			description: tAuth("onboarding.installIphoneDescription"),
			actions: [installAction("iphone")],
		},
		android: {
			title: tAuth("onboarding.installAndroidTitle"),
			description: tAuth("onboarding.installAndroidDescription"),
			actions: [installAction("android")],
		},
	};
}

function saveCopy(): Record<AdvertisedPlatform, StepCopy> {
	return {
		firefox: {
			title: tAuth("onboarding.saveBrowserTitle"),
			description: saveBrowserDescription(),
			actions: [saveArticleAction("firefox")],
		},
		chrome: {
			title: tAuth("onboarding.saveBrowserTitle"),
			description: saveBrowserDescription(),
			actions: [saveArticleAction("chrome")],
		},
		iphone: {
			title: tAuth("onboarding.saveIphoneTitle"),
			description: tAuth("onboarding.saveIphoneDescription"),
			actions: [saveArticleAction("iphone")],
		},
		android: {
			title: tAuth("onboarding.saveAndroidTitle"),
			description: tAuth("onboarding.saveAndroidDescription"),
			actions: [saveArticleAction("android")],
		},
	};
}

function emailStepActions(): OnboardingAction[] {
	return [
		{
			key: "see-inbox-address",
			method: "GET",
			href: CUSTOM_EMAILS_PATH,
			label: tAuth("onboarding.seeCustomEmail"),
			variant: "primary",
		},
		{
			key: "email-mark-done",
			method: "POST",
			href: READLIST_EMAIL_STEP_DONE_PATH,
			label: tAuth("onboarding.emailDone"),
			variant: "text",
		},
	];
}

function viewReadlistAction(): OnboardingAction {
	return {
		key: "view-readlist",
		method: "GET",
		href: READLIST_PATH,
		label: tAuth("onboarding.viewReadlist"),
		variant: "primary",
	};
}

/** Promises readiness, never results: the compute side compares against fewer
 * candidates than the raw save count (it excludes the article in hand and drops
 * uncrawled rows), so reaching the minimum makes Next Read possible, not certain. */
function nextReadDescription(savedCount: number): string {
	return hasEnoughSavesForNextRead(savedCount)
		? tAuth("onboarding.nextReadReady")
		: tAuth("onboarding.nextReadPending", { count: NEXT_READ_MINIMUM_SAVES });
}

export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
	{
		id: "install-extension",
		isApplicable: (ctx) => ctx.hasInstallableClient,
		title: (ctx) => ctx.hasInstallableClient ? installCopy()[ctx.platform].title : "",
		description: (ctx) => ctx.hasInstallableClient ? installCopy()[ctx.platform].description : "",
		isComplete: (ctx) => ctx.hasInstallableClient && ctx.installed,
		partialProgress: () => 0,
		actions: (ctx) => ctx.hasInstallableClient ? installCopy()[ctx.platform].actions : [],
	},
	{
		id: "save-first-article-via-extension",
		isApplicable: (ctx) => ctx.hasInstallableClient,
		title: (ctx) => ctx.hasInstallableClient ? saveCopy()[ctx.platform].title : "",
		description: (ctx) => ctx.hasInstallableClient ? saveCopy()[ctx.platform].description : "",
		isComplete: (ctx) => ctx.hasInstallableClient && ctx.savedArticle,
		partialProgress: () => 0,
		actions: (ctx) => ctx.hasInstallableClient ? saveCopy()[ctx.platform].actions : [],
	},
	{
		id: "receive-articles-by-email",
		isApplicable: (ctx) => ctx.hasInstallableClient && ctx.paidFeatures,
		title: () => tAuth("onboarding.emailTitle"),
		description: () => tAuth("onboarding.emailDescription"),
		isComplete: (ctx) => ctx.hasInstallableClient && (ctx.inboxArticleQueued || ctx.emailStepMarkedDone),
		partialProgress: () => 0,
		actions: emailStepActions,
	},
	{
		id: "connect-gmail",
		isApplicable: (ctx) => ctx.gmail !== undefined,
		isHidden: (ctx) => ctx.gmail?.dismissed === true,
		title: () => tAuth("onboarding.gmailTitle"),
		description: () => tAuth("onboarding.gmailDescription"),
		isComplete: (ctx) => ctx.gmail?.connected === true || ctx.gmail?.dismissed === true,
		partialProgress: () => 0,
		actions: () => [
			{ key: "connect-gmail", method: "GET", href: INTEGRATIONS_PATH, label: tAuth("onboarding.gmailTitle"), variant: "primary" },
			{ key: "gmail-dismiss", method: "POST", href: READLIST_GMAIL_STEP_DISMISS_PATH, label: tAuth("onboarding.gmailDismiss"), variant: "text" },
		],
	},
	{
		id: "create-smart-readlist",
		isApplicable: (ctx) => ctx.smartReadlist !== undefined,
		isComplete: (ctx) => ctx.smartReadlist?.count === 10,
		isHidden: (ctx) => ctx.smartReadlist?.count === 10,
		title: () => t("smartReadlist.title"),
		description: ({ smartReadlist: smart }) => smart?.configured ? t("smartReadlist.file")
			: smart?.target ? t("smartReadlist.configure") : t("smartReadlist.start"),
		chip: (ctx) => ctx.smartReadlist?.count === undefined ? t("smartReadlist.unavailable")
			: t("smartReadlist.progress", { count: ctx.smartReadlist.count }),
		partialProgress: (ctx) => (ctx.smartReadlist?.count ?? 0) / 10,
		actions: ({ smartReadlist: smart }) => [smartReadlistPrimaryAction(smart)],
	},
	{
		id: "save-enough-for-next-read",
		isApplicable: (ctx) => ctx.hasInstallableClient && ctx.paidFeatures,
		title: () => tAuth("onboarding.nextReadTitle", { count: NEXT_READ_MINIMUM_SAVES }),
		description: (ctx) => ctx.hasInstallableClient ? nextReadDescription(ctx.savedCount) : "",
		isComplete: (ctx) => ctx.hasInstallableClient && hasEnoughSavesForNextRead(ctx.savedCount),
		partialProgress: (ctx) => ctx.hasInstallableClient ? Math.min(ctx.savedCount, NEXT_READ_MINIMUM_SAVES) / NEXT_READ_MINIMUM_SAVES : 0,
		actions: () => [viewReadlistAction()],
		chip: (ctx) => ctx.hasInstallableClient ? tAuth("onboarding.nextReadChip", { saved: Math.min(ctx.savedCount, NEXT_READ_MINIMUM_SAVES), minimum: NEXT_READ_MINIMUM_SAVES }) : "",
	},
];

function smartReadlistPrimaryAction(smart: OnboardingContext["smartReadlist"]): OnboardingAction {
	if (!smart?.target) return { key: "create-readlist", method: "POST", href: READLIST_CREATE_PATH, label: t("smartReadlist.create"), variant: "primary" };
	if (!smart.configured) return { key: "set-preferences", method: "GET", href: `${readlistPreferencesPath(smart.target)}#${READLIST_SMART_SECTION_ID}`, label: t("smartReadlist.preferences"), variant: "primary" };
	if (smart.viewingTarget) return { key: "open-all", method: "GET", href: READLIST_PATH, label: t("smartReadlist.all"), variant: "primary" };
	return { key: "open-smart-readlist", method: "GET", href: buildReadlistUrl({ readlist: smart.target }), label: t("smartReadlist.open"), variant: "primary" };
}

function versionFor(steps: readonly OnboardingStep[]): string {
	return createHash("sha256")
		.update(steps.map((step) => step.id).sort().join("|"))
		.digest("hex")
		.slice(0, 8);
}

/** Preserve existing dismissal cookies for accounts that cannot connect Gmail. */
export const ONBOARDING_VERSION = "fd8f9d8a";
export const GMAIL_ONBOARDING_VERSION = "0e5d4ccc";

export function applicableOnboardingSteps(ctx: OnboardingContext): readonly OnboardingStep[] {
	return ONBOARDING_STEPS.filter((step) => step.isApplicable(ctx));
}

export function onboardingVersion(ctx: OnboardingContext): string {
	return versionFor(applicableOnboardingSteps(ctx));
}

export function hasOutstandingGmailStep(ctx: OnboardingContext): boolean {
	return ctx.gmail !== undefined && !ctx.gmail.connected && !ctx.gmail.dismissed;
}

export function hasOutstandingSmartReadlistStep(ctx: OnboardingContext): boolean {
	const smart = ctx.smartReadlist;
	return smart !== undefined && smart.count !== undefined && smart.count < 10;
}

export function firstOutstandingStep(
	ctx: OnboardingContext,
): OnboardingStep | undefined {
	return applicableOnboardingSteps(ctx).find((step) => !step.isComplete(ctx));
}

export function hasOutstandingStep(ctx: OnboardingContext): boolean {
	return firstOutstandingStep(ctx) !== undefined;
}

/** Dismiss token for the no-client escape card. Deliberately a fixed string,
 * NOT hashed from the step list like {@link ONBOARDING_VERSION}: a no-client
 * device never sees the steps, so editing them must not rotate this token and
 * re-surface a card the user already dismissed. Never collides with an
 * ONBOARDING_VERSION value (8 hex chars). Bump by hand only if the no-client
 * card's own content changes enough to warrant re-notifying dismissers. */
export const NO_CLIENT_ONBOARDING_VERSION = "no-client";

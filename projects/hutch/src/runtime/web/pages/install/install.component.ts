import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert";
import { render, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import {
	ANDROID_PLAY_STORE_URL,
	APPLE_ITUNES_APP_META,
	CLIENT_CATEGORIES,
	clientCategoryOfGroup,
	IPHONE_APP_STORE_URL,
	isClientName,
	SUPPORTED_CLIENTS,
} from "@packages/supported-clients";
import type {
	AdvertisedClientNameInGroup,
	ClientCategory,
	ClientName,
	SupportedClient,
} from "@packages/supported-clients";

import { switchHelpers } from "../../handlebars-switch";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { browserExtensionsOr } from "../../shared/client-enumerations";
import { MCP_GUIDE_PATH, MCP_SERVER_URL } from "../../shared/assistant-roster";
import { SAVE_INTENT_PROMPT } from "../mcp";
import { CLIENT_ICON_SVG } from "../../shared/client-icons";
import type { NativeClientPlatform } from "../../onboarding/native-client";
import { buildShareDemoVideo } from "../../shared/share-demo-video";
import { buildExtensionDemoVideo } from "../../shared/extension-demo-video";
import type { ExtensionDemoBrowser } from "../../shared/extension-demo-video";
import type { DemoVideo } from "../../shared/demo-video";
import { INSTALL_PAGE_STYLES } from "./install.styles";
import { GEMINI_MCP_ADD_COMMAND } from "../../shared/mcp-connect-commands";

import { firefoxS3Config } from "browser-extension-core/s3-config";

const INSTALL_TEMPLATE = readFileSync(join(__dirname, "install.template.html"), "utf-8");

const { t } = readerTranslator(hutchIntegrations);

/** The install page's per-phone-app SEO material — the sentence fragments and
 * the store-listing structured data — one entry per ADVERTISED phone app, so
 * the page cannot keep describing an app whose store listing does not exist. */
function nativeAppSeo() {
	return {
		iphone: {
			pitch: t("installPage.meta.appPitches.iphone"),
			shareSheet: t("installPage.structuredData.shareSheets.iphone"),
			structuredData: {
				"@context": "https://schema.org",
				"@type": "MobileApplication",
				name: t("installPage.structuredData.apps.iphone.name"),
				description: t("installPage.structuredData.apps.iphone.description"),
				applicationCategory: "ProductivityApplication",
				operatingSystem: "iOS, macOS",
				url: "https://readplace.com/install?client=iphone",
				installUrl: IPHONE_APP_STORE_URL,
				downloadUrl: IPHONE_APP_STORE_URL,
				offers: {
					"@type": "Offer",
					price: "0",
					priceCurrency: "USD",
				},
				publisher: {
					"@type": "Organization",
					name: "Readplace",
					url: "https://readplace.com",
				},
			},
		},
		android: {
			pitch: t("installPage.meta.appPitches.android"),
			shareSheet: t("installPage.structuredData.shareSheets.android"),
			structuredData: {
				"@context": "https://schema.org",
				"@type": "MobileApplication",
				name: t("installPage.structuredData.apps.android.name"),
				description: t("installPage.structuredData.apps.android.description"),
				applicationCategory: "ProductivityApplication",
				operatingSystem: "Android",
				url: "https://readplace.com/install?client=android",
				installUrl: ANDROID_PLAY_STORE_URL,
				downloadUrl: ANDROID_PLAY_STORE_URL,
				offers: {
					"@type": "Offer",
					price: "0",
					priceCurrency: "USD",
				},
				publisher: {
					"@type": "Organization",
					name: "Readplace",
					url: "https://readplace.com",
				},
			},
		},
	} satisfies Record<
		AdvertisedClientNameInGroup<"nativeApp">,
		{ pitch: string; shareSheet: string; structuredData: object }
	>;
}
const FIREFOX_LATEST_POINTER_URL = firefoxS3Config.getLatestPointerUrl("prod");

const INSTALL_COPY_SCRIPT = `<script src="/client-dist/clipboard-copy.client.js" defer></script>`;

/** The tab section each client CATEGORY renders as. `slug` is the stable value
 * behind `data-test-group` and the aria-labelledby id, so relabelling can't
 * silently break a selector; `label` is the visible heading. Keyed by
 * ClientCategory, so a new category is a compile error here until it is given a
 * tab section — which is what makes /install the place a category is "added". */
function categoryTabGroups() {
	return {
		contentCapture: { slug: "browsers", label: t("installPage.groups.browsers") },
		urlOnly: { slug: "ai", label: t("installPage.groups.ai") },
		notesSync: { slug: "notes", label: t("installPage.groups.notes") },
	} as const satisfies Record<ClientCategory, { slug: string; label: string }>;
}

type CategoryTabGroups = ReturnType<typeof categoryTabGroups>;

type BucketKey = CategoryTabGroups[keyof CategoryTabGroups]["slug"];

function clientByName(name: ClientName): SupportedClient {
	const client = SUPPORTED_CLIENTS.find((candidate) => candidate.name === name);
	assert(client, `Client missing from SUPPORTED_CLIENTS: ${name}`);
	return client;
}

const MCP_GUIDE_HREF = withInternalTracking(MCP_GUIDE_PATH, {
	source: "install-ai-panel",
	content: "mcp-guide",
});
const MCP_OTHER_CLIENTS_GUIDE_HREF = withInternalTracking(MCP_GUIDE_PATH, {
	source: "install-ai-panel",
	content: "mcp-guide-other-clients",
});

export function parseClient(value: unknown): ClientName {
	if (value === undefined) return "chrome";
	const raw = String(value);
	assert(isClientName(raw), `Unknown install client: ${raw}`);
	return raw;
}

export type FetchFirefoxDownloadUrl = () => Promise<string | null>;

export function initFetchFirefoxDownloadUrl(deps: { fetch: typeof fetch }): FetchFirefoxDownloadUrl {
	return async () => {
		const response = await deps.fetch(FIREFOX_LATEST_POINTER_URL);
		if (!response.ok) return null;
		const filename = (await response.text()).trim();
		if (!filename) return null;
		return firefoxS3Config.getExtensionDownloadUrl({ stage: "prod", filename });
	};
}

/** Whether this panel needs the self-hosted EXTENSION pointer fetched before it
 * can render its download CTA. Scoped to the browser-extension group because a
 * native app with no storefront is `selfHostedPointer` too, yet has no build for
 * that pointer to name. */
export function isSelfHostedDownload(client: ClientName): boolean {
	const found = clientByName(client);
	return found.group === "browserExtension" && found.install.kind === "selfHostedPointer";
}

interface InstallTab {
	key: ClientName;
	label: string;
	iconSvg: string;
	href: string;
	ariaCurrent?: "page";
}

interface InstallTabGroup {
	key: BucketKey;
	label: string;
	labelId: string;
	tabs: InstallTab[];
}

function buildTabGroups(active: ClientName): InstallTabGroup[] {
	const tabGroups = categoryTabGroups();
	const groups: InstallTabGroup[] = CLIENT_CATEGORIES.map((category) => {
		const { slug, label } = tabGroups[category];
		return { key: slug, label, labelId: `install-group-${slug}`, tabs: [] };
	});
	for (const client of SUPPORTED_CLIENTS) {
		const { slug } = tabGroups[clientCategoryOfGroup(client.group)];
		const target = groups.find((candidate) => candidate.key === slug);
		assert(target, `no install tab group for category slug ${slug}`);
		const isActive = client.name === active;
		target.tabs.push({
			key: client.name,
			label: client.displayName,
			iconSvg: CLIENT_ICON_SVG[client.name],
			href: withInternalTracking(`/install?client=${client.name}`, {
				source: "install-tabs",
				content: client.name,
			}),
			ariaCurrent: isActive ? "page" : undefined,
		});
	}
	// A category with no clients yet renders no empty heading.
	return groups.filter((group) => group.tabs.length > 0);
}

function browserSetupOutro(): string {
	return t("installPage.browser.outro");
}

function appSetupOutro(): string {
	return t("installPage.nativeApp.outro");
}

interface NativeAppDemoCopy {
	platform: NativeClientPlatform;
	ariaLabel: string;
	caption: string;
}

/** The recording carries the whole share flow, so the panel states only what it
 * cannot show — that this works from any browser, and that the same app runs on
 * a Mac. Everything the video demonstrates was removed rather than narrated
 * twice. */
function iphoneDemo() {
	return {
		platform: "ios",
		ariaLabel:
			t("installPage.nativeApp.iphone.demoAriaLabel"),
		caption: t("installPage.nativeApp.demoCaption"),
	} satisfies NativeAppDemoCopy;
}

function androidDemo() {
	return {
		platform: "android",
		ariaLabel:
			t("installPage.nativeApp.android.demoAriaLabel"),
		caption: t("installPage.nativeApp.demoCaption"),
	} satisfies NativeAppDemoCopy;
}

/** The panel copy each client GROUP needs. Indexed by the group a client
 * actually belongs to, so a client cannot be given another group's panel: the
 * `group` tag is dictated by the roster rather than hand-written beside it. */
type PanelCopy = {
	browserExtension: {
		group: "browserExtension";
		intro: string;
		ctaLabel: string;
		ctaTestId: string;
		demoBrowser: ExtensionDemoBrowser;
		demoAriaLabel: string;
		demoCaption: string;
	};
	nativeApp: {
		group: "nativeApp";
		title: string;
		lead: string;
		cta: { href: string; label: string; testId: string };
		demo: NativeAppDemoCopy;
		outro: string;
		outroTestId: string;
	};
	aiAssistant: { group: "aiAssistant"; intro: string; promptLabel: string; prompt: string; requirement: string };
	notesApp: {
		group: "notesApp";
		title: string;
		lead: string;
		ctaLabel: string;
		ctaTestId: string;
		setup: string;
	};
};

type ClientGroupOf<N extends ClientName> = Extract<SupportedClient, { name: N }>["group"];

function panelData() {
	return {
		firefox: {
			group: "browserExtension",
			intro:
				t("installPage.browser.firefox.intro"),
			ctaLabel: t("installPage.browser.firefox.cta"),
			ctaTestId: "download-firefox",
			demoBrowser: "firefox",
			demoAriaLabel:
				t("installPage.browser.firefox.demoAriaLabel"),
			demoCaption: t("installPage.browser.demoCaption"),
		},
		chrome: {
			group: "browserExtension",
			intro: t("installPage.browser.chrome.intro"),
			ctaLabel: t("installPage.browser.chrome.cta"),
			ctaTestId: "download-chrome",
			demoBrowser: "chrome",
			demoAriaLabel:
				t("installPage.browser.chrome.demoAriaLabel"),
			demoCaption: t("installPage.browser.demoCaption"),
		},
		iphone: {
			group: "nativeApp",
			title: t("installPage.nativeApp.iphone.title"),
			lead: t("installPage.nativeApp.iphone.lead"),
			cta: { href: IPHONE_APP_STORE_URL, label: t("installPage.nativeApp.iphone.cta"), testId: "download-iphone" },
			demo: iphoneDemo(),
			outro: appSetupOutro(),
			outroTestId: "ios-setup-outro",
		},
		android: {
			group: "nativeApp",
			title: t("installPage.nativeApp.android.title"),
			lead: t("installPage.nativeApp.android.lead"),
			cta: { href: ANDROID_PLAY_STORE_URL, label: t("installPage.nativeApp.android.cta"), testId: "download-android" },
			demo: androidDemo(),
			outro: appSetupOutro(),
			outroTestId: "android-setup-outro",
		},
		chatgpt: {
			group: "aiAssistant",
			intro:
				t("installPage.ai.chatgpt.intro"),
			promptLabel: t("installPage.ai.chatgpt.promptLabel"),
			prompt: "Connect to readplace.com so you can save pages to and read my reading list.",
			requirement:
				t("installPage.ai.chatgpt.requirement"),
		},
		gemini: {
			group: "aiAssistant",
			intro:
				t("installPage.ai.gemini.intro"),
			promptLabel: t("installPage.ai.gemini.promptLabel"),
			prompt: GEMINI_MCP_ADD_COMMAND,
			requirement:
				t("installPage.ai.gemini.requirement"),
		},
		claude: {
			group: "aiAssistant",
			intro:
				t("installPage.ai.claude.intro"),
			promptLabel: t("installPage.ai.claude.promptLabel"),
			prompt: "Connect to readplace.com so you can save pages to and read my reading list.",
			requirement:
				t("installPage.ai.claude.requirement"),
		},
		obsidian: {
			group: "notesApp",
			title: t("installPage.obsidian.title"),
			lead: t("installPage.obsidian.lead"),
			ctaLabel: t("installPage.obsidian.cta"),
			ctaTestId: "obsidian-install",
			setup: t("installPage.obsidian.setup"),
		},
	} satisfies { [N in ClientName]: PanelCopy[ClientGroupOf<N>] };
}

interface BrowserExtension {
	name: string;
	intro: string;
	downloadUrl: string | null;
	ctaLabel: string;
	ctaTestId: string;
	demo: DemoVideo & { ariaLabel: string; caption: string };
}

interface AiAssistant {
	name: string;
	intro: string;
	promptLabel: string;
	prompt: string;
	requirement: string;
	directInstallUrl: string | null;
	directInstallLabel: string;
}

interface NativeApp {
	key: ClientName;
	title: string;
	lead: string;
	cta: { href: string; label: string; testId: string };
	demo: DemoVideo & { ariaLabel: string; caption: string };
	outro: string;
	outroTestId: string;
}

interface NotesApp {
	key: ClientName;
	title: string;
	lead: string;
	cta: { href: string; label: string; testId: string };
	setup: string;
}

type PanelView =
	| { type: "browserExtension"; browser: BrowserExtension }
	| { type: "nativeApp"; app: NativeApp }
	| { type: "aiAssistant"; assistant: AiAssistant }
	| { type: "notesApp"; app: NotesApp };

function buildPanel(
	active: ClientName,
	firefoxDownloadUrl: string | null,
	staticBaseUrl: string,
): PanelView {
	const client = clientByName(active);
	const data = panelData()[active];
	switch (data.group) {
		case "browserExtension":
			return {
				type: "browserExtension",
				browser: {
					name: client.displayName,
					intro: data.intro,
					downloadUrl: client.install.kind === "store" ? client.install.url : firefoxDownloadUrl,
					ctaLabel: data.ctaLabel,
					ctaTestId: data.ctaTestId,
					demo: {
						...buildExtensionDemoVideo(data.demoBrowser, staticBaseUrl),
						ariaLabel: data.demoAriaLabel,
						caption: data.demoCaption,
					},
				},
			};
		case "nativeApp":
			return {
				type: "nativeApp",
				app: {
					key: client.name,
					title: data.title,
					lead: data.lead,
					cta: data.cta,
					demo: {
						...buildShareDemoVideo(data.demo.platform, staticBaseUrl),
						ariaLabel: data.demo.ariaLabel,
						caption: data.demo.caption,
					},
					outro: data.outro,
					outroTestId: data.outroTestId,
				},
			};
		case "aiAssistant":
			assert(
				client.install.kind === "mcpConnector",
				`${client.name} is an AI assistant, so it must install from the MCP connector`,
			);
			return {
				type: "aiAssistant",
				assistant: {
					name: client.displayName,
					intro: data.intro,
					promptLabel: data.promptLabel,
					prompt: data.prompt,
					requirement: data.requirement,
					directInstallUrl: client.install.directInstallUrl,
					directInstallLabel: t("installPage.ai.directInstall", { name: client.displayName }),
				},
			};
		case "notesApp":
			assert(
				client.install.kind === "communityDirectory",
				`${client.name} is a notes app, so it must install from the community directory`,
			);
			return {
				type: "notesApp",
				app: {
					key: client.name,
					title: data.title,
					lead: data.lead,
					cta: { href: client.install.listingUrl, label: data.ctaLabel, testId: data.ctaTestId },
					setup: data.setup,
				},
			};
	}
}

export function InstallPage(params: {
	firefox: string | null;
	client: ClientName;
	staticBaseUrl: string;
}): PageBody {
	const panel = buildPanel(params.client, params.firefox, params.staticBaseUrl);
	return {
		seo: {
			title: t("installPage.meta.title"),
			description: t("installPage.meta.description", {
				browsers: browserExtensionsOr(),
				appPitches: Object.values(nativeAppSeo()).map((app) => app.pitch).join(", "),
			}),
			canonicalUrl: "https://readplace.com/install",
			appleItunesApp: APPLE_ITUNES_APP_META,
			ogImage: `${params.staticBaseUrl}/screenshots/og-install-1200x630.png`,
			ogImageAlt: t("installPage.meta.ogImageAlt"),
			structuredData: [
				{
					"@context": "https://schema.org",
					"@type": "SoftwareApplication",
					name: "Readplace",
					description: t("installPage.structuredData.description", {
						browsers: browserExtensionsOr(),
						shareSheets: Object.values(nativeAppSeo()).map((app) => app.shareSheet).join(", "),
					}),
					applicationCategory: "ProductivityApplication",
					operatingSystem: "Windows, macOS, Linux, ChromeOS, iOS",
					url: "https://readplace.com/install",
					downloadUrl: "https://readplace.com/install",
					offers: {
						"@type": "Offer",
						price: "0",
						priceCurrency: "USD",
					},
					publisher: {
						"@type": "Organization",
						name: "Readplace",
						url: "https://readplace.com",
					},
				},
				...Object.values(nativeAppSeo()).map((app) => app.structuredData),
				{
					"@context": "https://schema.org",
					"@type": "BreadcrumbList",
					itemListElement: [
						{
							"@type": "ListItem",
							position: 1,
							name: t("installPage.structuredData.breadcrumb.home"),
							item: "https://readplace.com/",
						},
						{
							"@type": "ListItem",
							position: 2,
							name: t("installPage.structuredData.breadcrumb.install"),
							item: "https://readplace.com/install",
						},
					],
				},
			],
		},
		styles: INSTALL_PAGE_STYLES,
		bodyClass: "page-install",
		content: {
			html: render(
				INSTALL_TEMPLATE,
				{
					groups: buildTabGroups(params.client),
					panel,
					browserOutro: browserSetupOutro(),
					mcpServerUrl: MCP_SERVER_URL,
					mcpGuideHref: MCP_GUIDE_HREF,
					mcpOtherClientsGuideHref: MCP_OTHER_CLIENTS_GUIDE_HREF,
					saveIntentPrompt: SAVE_INTENT_PROMPT,
				},
				{ helpers: switchHelpers },
			),
		},
		scripts: panel.type === "aiAssistant" ? INSTALL_COPY_SCRIPT : undefined,
	};
}

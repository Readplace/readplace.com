import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import { ADVERTISED_CLIENTS } from "@packages/supported-clients";
import type { AdvertisedClientNameInGroup } from "@packages/supported-clients";
import { mcpOperationsWithEffect } from "@packages/domain/mcp";
import { NEWSLETTERS_PATH } from "@packages/domain/inbox";

import { MCP_CONNECT_STYLES } from "./mcp-connect.styles";
import { MCP_SERVER_URL } from "../../shared/assistant-roster";
import { GEMINI_MCP_ADD_COMMAND } from "../../shared/mcp-connect-commands";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";

const MCP_CONNECT_TEMPLATE = readFileSync(join(__dirname, "mcp-connect.template.html"), "utf-8");

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

type McpTool = {
	readonly name: string;
	readonly requirement: string;
	readonly steps: readonly string[];
};

/**
 * Durable, non-version-specific connection steps for each client family; we
 * deliberately avoid menu-label minutiae that rots.
 */
const MCP_SETUP = {
	chatgpt: {
		requirement:
			t("mcpConnect.setup.chatgpt.requirement"),
		steps: [
			t("mcpConnect.setup.chatgpt.steps.s0"),
			t("mcpConnect.setup.chatgpt.steps.s1"),
			t("mcpConnect.setup.chatgpt.steps.s2"),
		],
	},
	gemini: {
		requirement:
			t("mcpConnect.setup.gemini.requirement"),
		steps: [
			t("mcpConnect.setup.gemini.steps.s0"),
			t("mcpConnect.setup.gemini.steps.s1", { command: GEMINI_MCP_ADD_COMMAND }),
			t("mcpConnect.setup.gemini.steps.s2"),
			t("mcpConnect.setup.gemini.steps.s3"),
		],
	},
	claude: {
		requirement:
			t("mcpConnect.setup.claude.requirement"),
		steps: [
			t("mcpConnect.setup.claude.steps.s0"),
			t("mcpConnect.setup.claude.steps.s1"),
			t("mcpConnect.setup.claude.steps.s2"),
		],
	},
} satisfies Record<AdvertisedClientNameInGroup<"aiAssistant">, Omit<McpTool, "name">>;

const PERPLEXITY_CARD: McpTool = {
	name: "Perplexity",
	requirement: t("mcpConnect.setup.perplexity.requirement"),
	steps: [
		t("mcpConnect.setup.perplexity.steps.s0"),
		t("mcpConnect.setup.perplexity.steps.s1"),
		t("mcpConnect.setup.perplexity.steps.s2"),
		t("mcpConnect.setup.perplexity.steps.s3"),
	],
};

const OTHER_CLIENTS_CARD: McpTool = {
	name: t("mcpConnect.setup.otherClients.name"),
	requirement:
		t("mcpConnect.setup.otherClients.requirement"),
	steps: [
		t("mcpConnect.setup.otherClients.steps.s0"),
		t("mcpConnect.setup.otherClients.steps.s1"),
		t("mcpConnect.setup.otherClients.steps.s2"),
		t("mcpConnect.setup.otherClients.steps.s3"),
	],
};

const MCP_TOOLS: readonly McpTool[] = [
	...ADVERTISED_CLIENTS.flatMap((client) =>
		client.group === "aiAssistant" ? [{ name: client.displayName, ...MCP_SETUP[client.name] }] : [],
	),
	PERPLEXITY_CARD,
	OTHER_CLIENTS_CARD,
];

const GETTING_STARTED_PROMPT = "Connect my reading list to readplace.com/mcp.";

export const SAVE_INTENT_PROMPT = "Save this research to my readplace.";

const GETTING_STARTED = [
	{ label: t("mcpConnect.gettingStarted.once"), prompt: GETTING_STARTED_PROMPT },
	{ label: t("mcpConnect.gettingStarted.afterwards"), prompt: SAVE_INTENT_PROMPT },
] as const;

const EXAMPLE_PROMPTS = [
	"Save this page to Readplace",
	"Save the sources you used in this answer to my Readplace readlist",
	"What's waiting in my readlist?",
] as const;

const ASSISTANT_CAPABILITIES = [
	...mcpOperationsWithEffect("save"),
	...mcpOperationsWithEffect("read"),
	...mcpOperationsWithEffect("update"),
];

const APP_ONLY_OPERATIONS = mcpOperationsWithEffect("appOnly");

const ORIGIN = "https://readplace.com";
const CANONICAL_URL = `${ORIGIN}/mcp`;

const MCP_CONNECT_TITLE = "Connect Readplace to your AI assistant";

const MCP_CONNECT_DESCRIPTION =
	"Readplace runs an MCP server. Connect ChatGPT, Gemini, Claude, Perplexity, or any MCP client and your assistant can save pages to your readlist and list back what you have saved.";

const MCP_COPY_SCRIPT = `<script src="/client-dist/clipboard-copy.client.js" defer></script>`;

export const MCP_GUIDE_ORIGIN_PARAM = "from";

export type McpGuideOrigin = "connectors" | "elsewhere";

export function parseMcpGuideOrigin(query: Record<string, unknown>): McpGuideOrigin {
	return query[MCP_GUIDE_ORIGIN_PARAM] === "connectors" ? "connectors" : "elsewhere";
}

const BACK_LINKS: Record<McpGuideOrigin, { href: string; label: string } | undefined> = {
	connectors: {
		href: withInternalTracking(NEWSLETTERS_PATH, { source: "mcp-connect", content: "back-to-connectors" }),
		label: "Connectors",
	},
	elsewhere: undefined,
};

export function McpConnectPage(input: { origin: McpGuideOrigin }): PageBody {
	return {
		seo: {
			title: `${MCP_CONNECT_TITLE} (MCP) — Readplace`,
			description: MCP_CONNECT_DESCRIPTION,
			canonicalUrl: CANONICAL_URL,
			robots: "index, follow",
			structuredData: [
				{
					"@context": "https://schema.org",
					"@type": "WebPage",
					"@id": CANONICAL_URL,
					name: MCP_CONNECT_TITLE,
					url: CANONICAL_URL,
					description: MCP_CONNECT_DESCRIPTION,
					isPartOf: { "@type": "WebSite", name: "Readplace", url: ORIGIN },
					about: { "@id": `${ORIGIN}/#app` },
				},
				...MCP_TOOLS.map((tool) => ({
					"@context": "https://schema.org",
					"@type": "HowTo",
					name: `Connect Readplace to ${tool.name}`,
					description: tool.requirement,
					step: tool.steps.map((text, index) => ({
						"@type": "HowToStep",
						position: index + 1,
						text,
					})),
				})),
				{
					"@context": "https://schema.org",
					"@type": "BreadcrumbList",
					itemListElement: [
						{ "@type": "ListItem", position: 1, name: "Home", item: `${ORIGIN}/` },
						{ "@type": "ListItem", position: 2, name: "Connect your AI assistant", item: CANONICAL_URL },
					],
				},
			],
		},
		styles: MCP_CONNECT_STYLES,
		bodyClass: "page-mcp-connect",
		content: {
			html: render(MCP_CONNECT_TEMPLATE, {
				back: BACK_LINKS[input.origin],
				serverUrl: MCP_SERVER_URL,
				gettingStarted: GETTING_STARTED,
				tools: MCP_TOOLS,
				examples: EXAMPLE_PROMPTS,
				capabilities: ASSISTANT_CAPABILITIES,
				appOnlyOperations: APP_ONLY_OPERATIONS,
			}),
		},
		scripts: MCP_COPY_SCRIPT,
	};
}

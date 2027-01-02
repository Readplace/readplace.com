import { WEB_SURFACE } from "@packages/web-shell";
import { parseHTML } from "linkedom";
import assert from "node:assert/strict";
import type { GmailConnection } from "@packages/domain/gmail";
import { CUSTOM_EMAILS_PATH, InboxAddressSchema } from "@packages/domain/inbox";
import { OAuthClientIdSchema } from "@packages/domain/oauth";
import { UserIdSchema } from "@packages/domain/user";
import { GMAIL_CONNECT_PATH } from "./gmail-connect.url";
import { GMAIL_PATH } from "./gmail.url";
import { toIntegrationsIndexViewModel } from "./integrations-index.viewmodel";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const GATEWAY = InboxAddressSchema.parse("gmail-a7b2c9@read.place");

function connection(overrides: Partial<GmailConnection> = {}): GmailConnection {
	return {
		userId: USER,
		gatewayAddress: GATEWAY,
		accountEmail: undefined,
		connectedAt: "2026-08-27T00:00:00.000Z",
		forwardingConfirmedAt: undefined,
		lastConfirmError: undefined,
		filterCount: undefined,
		filterSenderCount: undefined,
		filterUpdatedAt: undefined,
		lastFilterError: undefined,
		revokedAt: undefined,
		revokedReason: undefined,
		disconnectRequestedAt: undefined,
		...overrides,
	};
}

type IndexInput = Parameters<typeof toIntegrationsIndexViewModel>[0];

type GmailIndexInput = Omit<IndexInput, "activeCustomEmailCount" | "canConnectGmail" | "paidFeaturesLocked" | "connectedClientIds" | "offer" | "surface" | "backLink" | "createReadlistHtml" | "kindleConfigured"> & { canConnectGmail?: boolean; offer?: IndexInput["offer"] };

function indexViewModel(input: GmailIndexInput) {
	return toIntegrationsIndexViewModel({ surface: WEB_SURFACE, backLink: undefined, createReadlistHtml: "", kindleConfigured: false,  offer: undefined, canConnectGmail: true, paidFeaturesLocked: false, ...input, activeCustomEmailCount: 0, connectedClientIds: [] });
}

function aiAssistantRow(connectedClientIds: string[]) {
	const row = toIntegrationsIndexViewModel({ surface: WEB_SURFACE, backLink: undefined, createReadlistHtml: "", kindleConfigured: false,
		connection: undefined,
		activeCustomEmailCount: 0,
		offer: undefined,
		canConnectGmail: true, paidFeaturesLocked: false,
		connectedClientIds: connectedClientIds.map((id) => OAuthClientIdSchema.parse(id)),
	}).services.find((s) => s.key === "ai-assistant");
	assert(row, "the AI assistant row is always present");
	return row;
}

function gmailRow(input: GmailIndexInput) {
	const gmail = indexViewModel(input).services.find((s) => s.key === "gmail");
	assert(gmail, "the Gmail row is always present");
	return gmail;
}

describe("toIntegrationsIndexViewModel", () => {
	it("lists Newsletters from Gmail, then Custom Emails, then the AI assistant, then the API", () => {
		const vm = indexViewModel({ connection: undefined });

		assert.deepEqual(
			vm.services.map((s) => [s.key, s.name]),
			[["gmail", "Newsletters from Gmail"], ["custom-emails", "My Custom Emails"], ["ai-assistant", "AI assistant"], ["api", "Readplace API"]],
		);
	});

	it("offers to set up an AI assistant through the guide while none is connected", () => {
		const row = aiAssistantRow([]);

		assert.equal(row.statusKey, "not-set-up");
		assert.equal(row.statusLabel, "Not set up");
		assert.equal(row.statusModifier, "integrations__status--not-set-up");
		assert.equal(row.iconName, "sparkles");
		assert.equal(
			row.description,
			"Let ChatGPT, Gemini, or Claude save links into your readlists and read your saved articles back to you.",
		);
		assert.equal(row.accountEmail, undefined);
		assert.deepEqual(
			row.actions.map((a) => [a.key, a.method, a.href, a.label, a.variant, a.boost]),
			[[
				"ai-assistant-setup",
				"GET",
				"/mcp?utm_source=integrations&utm_medium=internal&utm_content=ai-assistant-setup",
				"Set up",
				"primary",
				false,
			]],
		);
	});

	it("counts the connected assistants and offers the guide instead of set-up", () => {
		const row = aiAssistantRow(["dyn_claude", "dyn_chatgpt"]);

		assert.equal(row.statusKey, "active");
		assert.equal(row.statusLabel, "2 connected");
		assert.equal(row.statusModifier, "integrations__status--active");
		assert.deepEqual(
			row.actions.map((a) => [a.key, a.method, a.href, a.label, a.variant, a.boost]),
			[[
				"ai-assistant-guide",
				"GET",
				"/mcp?utm_source=integrations&utm_medium=internal&utm_content=ai-assistant-guide",
				"See guide",
				"neutral",
				false,
			]],
		);
	});

	it("does not count the extension or the phone app as an assistant", () => {
		assert.equal(aiAssistantRow(["hutch-chrome-extension", "ios-app", "dyn_claude"]).statusLabel, "1 connected");
	});

	it("shows the AI assistant as not set up when only built-in apps are connected", () => {
		const row = aiAssistantRow(["hutch-chrome-extension", "ios-app"]);

		assert.equal(row.statusKey, "not-set-up");
		assert.equal(row.statusLabel, "Not set up");
		assert.deepEqual(row.actions.map((a) => a.key), ["ai-assistant-setup"]);
	});

	it("counts the active custom emails and links to manage them", () => {
		const customEmails = toIntegrationsIndexViewModel({ surface: WEB_SURFACE, backLink: undefined, createReadlistHtml: "", kindleConfigured: false,  offer: undefined, connection: undefined, activeCustomEmailCount: 2, canConnectGmail: true, paidFeaturesLocked: false, connectedClientIds: [] })
			.services.find((s) => s.key === "custom-emails");
		assert(customEmails, "the Custom Emails row is always present");

		assert.equal(customEmails.statusKey, "active");
		assert.equal(customEmails.statusLabel, "2 active");
		assert.equal(customEmails.statusModifier, "integrations__status--active");
		assert.deepEqual(
			customEmails.actions.map((a) => [a.key, a.method, a.href, a.label, a.boost]),
			[[
				"custom-emails",
				"GET",
				`${CUSTOM_EMAILS_PATH}?utm_source=integrations&utm_medium=internal&utm_content=custom-emails`,
				"Manage",
				false,
			]],
		);
	});

	it("shows custom emails as not set up while none is active", () => {
		const customEmails = toIntegrationsIndexViewModel({ surface: WEB_SURFACE, backLink: undefined, createReadlistHtml: "", kindleConfigured: false,  offer: undefined, connection: undefined, activeCustomEmailCount: 0, canConnectGmail: true, paidFeaturesLocked: false, connectedClientIds: [] })
			.services.find((s) => s.key === "custom-emails");
		assert(customEmails, "the Custom Emails row is always present");

		assert.equal(customEmails.statusKey, "not-set-up");
		assert.equal(customEmails.statusLabel, "Not set up");
	});

	it("locks custom emails for a free-plan reader who can upgrade, keeping Manage", () => {
		const customEmails = toIntegrationsIndexViewModel({ surface: WEB_SURFACE, backLink: undefined, createReadlistHtml: "", kindleConfigured: false,
			offer: { popoverId: "subscribe-plans", plansPath: "/account/plans", checkedPlan: "monthly" },
			connection: undefined,
			activeCustomEmailCount: 1,
			canConnectGmail: false,
			paidFeaturesLocked: true,
			connectedClientIds: [],
		}).services.find((s) => s.key === "custom-emails");
		assert(customEmails, "the Custom Emails row is always present");

		assert.equal(customEmails.description, "Custom emails are part of a paid plan.");
		assert.deepEqual(customEmails.actions.map((a) => [a.key, a.variant]), [["custom-emails", "secondary"]]);
		assert.equal(customEmails.locks.length, 1);
		const lock = parseHTML(`<div>${customEmails.locks[0]}</div>`).document;
		const trigger = lock.querySelector('[data-test-action="upgrade-open"]');
		assert(trigger);
		assert.equal(trigger.getAttribute("data-test-needs-upgrade"), "custom-emails");
		assert.equal(trigger.querySelector(".needs-upgrade__label")?.textContent, "Set up custom emails");
		assert.equal(
			lock.querySelector('[data-test-action="upgrade-fallback"]')?.getAttribute("href"),
			"/account/plans?utm_source=connectors&utm_medium=internal&utm_content=upgrade-custom-emails",
		);
	});

	it("says creating custom emails isn't included, keeping Manage, for a free-plan reader on a surface with no offer", () => {
		const customEmails = toIntegrationsIndexViewModel({ surface: WEB_SURFACE, backLink: undefined, createReadlistHtml: "", kindleConfigured: false,
			offer: undefined,
			connection: undefined,
			activeCustomEmailCount: 0,
			canConnectGmail: false,
			paidFeaturesLocked: true,
			connectedClientIds: [],
		}).services.find((s) => s.key === "custom-emails");
		assert(customEmails, "the Custom Emails row is always present");

		assert.equal(customEmails.description, "Creating email addresses isn't included in your plan.");
		assert.deepEqual(customEmails.locks, []);
		assert.deepEqual(
			customEmails.actions.map((a) => [a.key, a.href, a.label, a.variant]),
			[["custom-emails", `${CUSTOM_EMAILS_PATH}?utm_source=integrations&utm_medium=internal&utm_content=custom-emails`, "Manage", "secondary"]],
		);
	});

	it("offers Connect behind the experimental disclaimer while Gmail is not set up", () => {
		const gmail = gmailRow({ connection: undefined });

		assert.equal(gmail.statusKey, "disconnected");
		assert.equal(gmail.statusLabel, "Not set up");
		assert.deepEqual(
			gmail.actions.map((a) => [a.key, a.method, a.href, a.variant, a.confirmPopoverId]),
			[[
				"connect",
				"POST",
				`${GMAIL_CONNECT_PATH}?utm_source=integrations&utm_medium=internal&utm_content=connect`,
				"primary",
				"gmail-connect-disclaimer",
			]],
		);
	});

	it.each([
		["a reader who may connect", true],
		["a reader who must upgrade first", false],
	])("tags Gmail as beta and Custom Emails as not for %s", (_reader, canConnectGmail) => {
		const vm = toIntegrationsIndexViewModel({ surface: WEB_SURFACE, backLink: undefined, createReadlistHtml: "", kindleConfigured: false,  offer: undefined, connection: undefined, activeCustomEmailCount: 0, canConnectGmail, paidFeaturesLocked: false, connectedClientIds: [] });

		assert.deepEqual(
			vm.services.map((s) => [s.key, s.beta]),
			[["gmail", true], ["custom-emails", false], ["ai-assistant", false], ["api", false]],
		);
	});

	it.each([
		[undefined, []],
		[connection({ revokedAt: "2026-08-27T01:00:00.000Z", revokedReason: "invalid-grant" }), ["manage"]],
		[connection(), ["finish-setup"]],
		[connection({ forwardingConfirmedAt: "2026-08-27T00:05:00.000Z" }), ["manage"]],
	])("says Gmail isn't included, with no upgrade, keeping setup and management for connection %j on a surface with no offer", (existing, actions) => {
		const gmail = gmailRow({ connection: existing, canConnectGmail: false });

		assert.equal(gmail.description, "Connecting Gmail isn't included in your plan.");
		assert.deepEqual(gmail.locks, []);
		assert.deepEqual(gmail.actions.map((action) => [action.key, action.variant]), actions.map((key) => [key, "secondary"]));
	});

	it.each([
		[undefined, [], "Connect Gmail"],
		[connection({ revokedAt: "2026-08-27T01:00:00.000Z", revokedReason: "invalid-grant" }), ["manage"], "Connect Gmail"],
		[connection(), ["finish-setup"], "Keep Gmail connected"],
		[connection({ forwardingConfirmedAt: "2026-08-27T00:05:00.000Z" }), ["manage"], "Keep Gmail connected"],
	])("locks Gmail for a reader who can upgrade, keeping setup and management for connection %j", (existing, actions, label) => {
		const gmail = gmailRow({
			connection: existing,
			canConnectGmail: false,
			offer: { popoverId: "subscribe-plans", plansPath: "/account/plans", checkedPlan: "monthly" },
		});

		assert.equal(gmail.description, "Gmail integration is only available with an active paid subscription.");
		assert.deepEqual(gmail.actions.map((action) => [action.key, action.variant]), actions.map((key) => [key, "secondary"]));
		assert.equal(gmail.locks.length, 1);
		const lock = parseHTML(`<div>${gmail.locks[0]}</div>`).document;
		const trigger = lock.querySelector('[data-test-action="upgrade-open"]');
		assert(trigger);
		assert.equal(trigger.getAttribute("data-test-needs-upgrade"), "connect-gmail");
		assert.equal(trigger.getAttribute("popovertarget"), "subscribe-plans");
		assert.equal(trigger.querySelector(".needs-upgrade__label")?.textContent, label);
		assert.equal(trigger.classList.contains("btn--primary"), true);
		assert.equal(trigger.classList.contains("btn--s"), true);
		assert.equal(
			lock.querySelector('[data-test-action="upgrade-fallback"]')?.getAttribute("href"),
			"/account/plans?utm_source=connectors&utm_medium=internal&utm_content=upgrade-connect-gmail",
		);
	});

	it("carries no lock on a row the reader may act on", () => {
		const vm = toIntegrationsIndexViewModel({ surface: WEB_SURFACE, backLink: undefined, createReadlistHtml: "", kindleConfigured: false,
			connection: undefined,
			activeCustomEmailCount: 0,
			connectedClientIds: [],
			canConnectGmail: true, paidFeaturesLocked: false,
			offer: { popoverId: "subscribe-plans", plansPath: "/account/plans", checkedPlan: "monthly" },
		});

		assert.deepEqual(vm.services.map((service) => service.locks), [[], [], [], []]);
	});

	it("sends an unconfirmed connection to step 2 as the pressing action", () => {
		const gmail = gmailRow({ connection: connection() });

		assert.equal(gmail.statusKey, "awaiting-confirmation");
		assert.equal(gmail.statusLabel, "Step 2 of 2");
		assert.deepEqual(
			gmail.actions.map((a) => [a.key, a.method, a.href, a.variant]),
			[[
				"finish-setup",
				"GET",
				`${GMAIL_PATH}?utm_source=integrations&utm_medium=internal&utm_content=finish-setup`,
				"primary",
			]],
		);
	});

	it("sends a failed confirmation back to step 2 as the pressing action", () => {
		const gmail = gmailRow({
			connection: connection({
				lastConfirmError: { reason: "token-rejected", at: "2026-08-28T00:00:00.000Z" },
			}),
		});

		assert.equal(gmail.statusKey, "confirm-failed");
		assert.equal(gmail.statusLabel, "Needs attention");
		assert.deepEqual(
			gmail.actions.map((a) => [a.key, a.method, a.href, a.variant]),
			[[
				"finish-setup",
				"GET",
				`${GMAIL_PATH}?utm_source=integrations&utm_medium=internal&utm_content=finish-setup`,
				"primary",
			]],
		);
	});

	it("offers a quiet Manage once the connection is healthy", () => {
		const gmail = gmailRow({
			connection: connection({ forwardingConfirmedAt: "2026-08-27T00:05:00.000Z" }),
		});

		assert.equal(gmail.statusKey, "ready-to-filter");
		assert.equal(gmail.statusLabel, "Not forwarding yet");
		assert.deepEqual(
			gmail.actions.map((a) => [a.key, a.method, a.href, a.variant]),
			[[
				"manage",
				"GET",
				`${GMAIL_PATH}?utm_source=integrations&utm_medium=internal&utm_content=manage`,
				"neutral",
			]],
		);
	});

	it("keeps Manage quiet while a filter is live", () => {
		const gmail = gmailRow({
			connection: connection({
				forwardingConfirmedAt: "2026-08-27T00:05:00.000Z",
				filterCount: 1,
			}),
		});

		assert.equal(gmail.statusKey, "filtering");
		assert.equal(gmail.statusLabel, "Connected");
		assert.deepEqual(
			gmail.actions.map((a) => [a.key, a.method, a.href, a.variant]),
			[[
				"manage",
				"GET",
				`${GMAIL_PATH}?utm_source=integrations&utm_medium=internal&utm_content=manage`,
				"neutral",
			]],
		);
	});

	it("promotes Manage to the pressing action when the last filter write failed", () => {
		const gmail = gmailRow({
			connection: connection({
				forwardingConfirmedAt: "2026-08-27T00:05:00.000Z",
				lastFilterError: {
					code: "query-too-long",
					forwardTo: "gmail-a7b2c9@read.place",
					senderCount: 40,
					senderCapacity: 36,
					at: "2026-08-27T02:00:00.000Z",
				},
			}),
		});

		assert.equal(gmail.statusKey, "filter-failed");
		assert.equal(gmail.statusLabel, "Needs attention");
		assert.deepEqual(
			gmail.actions.map((a) => [a.key, a.method, a.href, a.variant]),
			[[
				"manage",
				"GET",
				`${GMAIL_PATH}?utm_source=integrations&utm_medium=internal&utm_content=manage`,
				"primary",
			]],
		);
	});

	it("offers nothing to press while the teardown the reader asked for is still running", () => {
		const gmail = gmailRow({
			connection: connection({
				forwardingConfirmedAt: "2026-08-27T00:05:00.000Z",
				filterCount: 1,
				disconnectRequestedAt: "2026-08-27T03:00:00.000Z",
			}),
		});

		assert.equal(gmail.statusKey, "disconnecting");
		assert.equal(gmail.statusLabel, "Disconnecting\u2026");
		assert.deepEqual(gmail.actions, []);
	});

	it("asks for a reconnect once Google ends the grant", () => {
		const gmail = gmailRow({
			connection: connection({
				revokedAt: "2026-08-27T01:00:00.000Z",
				revokedReason: "invalid-grant",
			}),
		});

		assert.equal(gmail.statusKey, "revoked");
		assert.equal(gmail.statusLabel, "Reconnect needed");
		assert.deepEqual(
			gmail.actions.map((a) => [a.key, a.method, a.href, a.variant, a.confirmPopoverId]),
			[[
				"reconnect",
				"POST",
				`${GMAIL_CONNECT_PATH}?utm_source=integrations&utm_medium=internal&utm_content=reconnect`,
				"primary",
				undefined,
			]],
		);
	});

	it("renders no alert on a plain visit", () => {
		const vm = indexViewModel({ connection: undefined });

		assert.deepEqual(vm.alerts, []);
	});

	it("explains each connect failure the callback can redirect with", () => {
		for (const error of [
			"oauth_denied",
			"oauth_state",
			"oauth_scope",
			"oauth_metadata_scope",
			"oauth_metadata_scope_first_connect",
			"oauth_account_changed",
			"oauth_exchange",
			"oauth_signed_out",
		]) {
			const vm = indexViewModel({ connection: undefined, error });
			assert.deepEqual(
				vm.alerts.map((a) => a.key),
				[error],
			);
		}
	});

	it.each([
		[
			"oauth_metadata_scope_first_connect",
			"Readplace needs permission to read message headers so you can choose senders from your mailbox. Connect again and leave that permission ticked.",
		],
		[
			"oauth_metadata_scope",
			"Reconnect Gmail and allow Readplace to read message headers so you can choose senders from your mailbox. The newsletters you set up stay in place.",
		],
	])("says the right thing for %s", (error, message) => {
		const vm = indexViewModel({ connection: undefined, error });
		assert.deepEqual(vm.alerts, [{ key: error, message }]);
	});

	it("ignores an error code it does not recognise rather than rendering an empty alert", () => {
		const vm = indexViewModel({ connection: undefined, error: "made-up" });

		assert.deepEqual(vm.alerts, []);
	});

	it("explains what the reader must remove in Gmail after a disconnect", () => {
		const vm = indexViewModel({
			connection: connection({
				forwardingConfirmedAt: "2026-08-27T00:05:00.000Z",
				filterCount: 1,
				disconnectRequestedAt: "2026-08-27T03:00:00.000Z",
			}),
			notice: "gmail_disconnected",
		});

		assert.deepEqual(
			vm.notices.map((n) => n.key),
			["gmail_disconnected"],
		);
		const notice = vm.notices[0];
		assert(notice, "the disconnect notice must render");
		assert(
			notice.message.includes("forwarding address"),
			"the notice names what the reader must remove",
		);
		assert(
			notice.message.includes("Forwarding and POP/IMAP"),
			"the notice names the Gmail menu path to remove it under",
		);
	});

	it("ignores a notice key it does not recognise rather than rendering an empty notice", () => {
		const vm = indexViewModel({ connection: undefined, notice: "made-up" });

		assert.deepEqual(vm.notices, []);
	});
});

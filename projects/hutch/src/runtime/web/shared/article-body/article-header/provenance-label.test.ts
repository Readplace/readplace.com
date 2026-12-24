import { iconSvg } from "@packages/ui-icons";
import { CLIENT_ICON_SVG } from "../../client-icons";
import { provenanceLabel, provenanceTitle } from "./provenance-label";

describe("provenanceLabel", () => {
	it("identifies automatic suggestions and legacy founder seeds", () => {
		expect(
			provenanceLabel({
				kind: "hn-suggestion",
				campaignId: "hn-starter-v1",
				snapshotAt: "date",
				hnItemId: 1,
				rank: 1,
			}),
		).toEqual({ label: "Added by Readplace from Hacker News" });
		expect(provenanceLabel({ kind: "founder-seed" })).toEqual({ label: "Added by Readplace" });
	});
	it("names the surface a save came from", () => {
		expect([
			provenanceLabel({ kind: "web" }),
			provenanceLabel({ kind: "import" }),
			provenanceLabel({ kind: "upload" }),
			provenanceLabel({ kind: "client", clientName: "chrome" }),
			provenanceLabel({ kind: "email", senderEmail: "news@example.com" }),
			provenanceLabel({ kind: "mcp", registeredName: "Claude" }),
		]).toEqual([
			{ label: "via Web" },
			{ label: "via Import" },
			{ label: "via Upload" },
			{ label: "via Chrome", iconSvg: CLIENT_ICON_SVG.chrome },
			{ label: "via news@example.com", iconSvg: iconSvg("envelope") },
			{ label: "via Claude", iconSvg: CLIENT_ICON_SVG.claude },
		]);
	});

	it("says nothing for a client that has since left the roster, rather than showing its stored slug", () => {
		expect(provenanceLabel({ kind: "client", clientName: "netscape" })).toBeUndefined();
	});

	it("names the medium alone when the email carried no parseable sender, so the tag never reads 'via '", () => {
		expect(provenanceLabel({ kind: "email", senderEmail: "   " })).toEqual({
			label: "via Email",
			iconSvg: iconSvg("envelope"),
		});
	});

	it("names the newsletter a recognised sender publishes, in place of its address", () => {
		expect(provenanceLabel({ kind: "newsletter", name: "TLDR", senderEmail: "dan@tldr.tech" })).toEqual({
			label: "via TLDR",
			iconSvg: iconSvg("envelope"),
			sender: { name: "TLDR", address: "dan@tldr.tech" },
		});
	});

	it("names the email a delivered save came from by its subject, and carries what its panel shows", () => {
		const receivedAtMessageId = "2026-12-11T22:26:31.530Z#<issue@example.com>";
		expect(
			provenanceLabel({
				kind: "email",
				senderEmail: " news@example.com ",
				subject: "  Fwd: New Local Stories ",
				delivery: { channel: "inbox", receivedAtMessageId, inboxAddress: "inbox-abc123@read.place" },
			}),
		).toStrictEqual({
			label: 'From the email "Fwd: New Local Stories"',
			iconSvg: iconSvg("envelope"),
			sourceEmail: {
				href: "/inbox/2026-12-11T22%3A26%3A31.530Z%23%3Cissue%40example.com%3E",
				subject: "Fwd: New Local Stories",
				from: { address: "news@example.com" },
				arrival: { channel: "inbox", address: "inbox-abc123@read.place" },
				receivedAt: "2026-12-11T22:26:31.530Z",
			},
		});
	});

	it("names the newsletter behind a delivered save in the panel and as the sender, not in the label", () => {
		const receivedAtMessageId = "2026-12-11T22:26:31.530Z#<issue@example.com>";
		expect(
			provenanceLabel({
				kind: "newsletter",
				name: "TLDR",
				senderEmail: "dan@tldr.tech",
				subject: "TLDR 2026-12-11",
				delivery: { channel: "gmail", receivedAtMessageId },
			}),
		).toStrictEqual({
			label: 'From the email "TLDR 2026-12-11"',
			iconSvg: iconSvg("envelope"),
			sourceEmail: {
				href: "/inbox/2026-12-11T22%3A26%3A31.530Z%23%3Cissue%40example.com%3E",
				subject: "TLDR 2026-12-11",
				from: { name: "TLDR", address: "dan@tldr.tech" },
				arrival: { channel: "gmail" },
				receivedAt: "2026-12-11T22:26:31.530Z",
			},
			sender: { name: "TLDR", address: "dan@tldr.tech" },
		});
	});

	it.each([
		{ save: "stored before subjects were", subject: undefined },
		{ save: "whose email had a blank subject", subject: "   " },
	])("says only that it was an email for a delivered save $save, and leaves out a blank sender", ({ subject }) => {
		const receivedAtMessageId = "2026-12-11T22:26:31.530Z#<issue@example.com>";
		expect(
			provenanceLabel({ kind: "email", senderEmail: " ", subject, delivery: { channel: "gmail", receivedAtMessageId } }),
		).toStrictEqual({
			label: "From an email",
			iconSvg: iconSvg("envelope"),
			sourceEmail: {
				href: "/inbox/2026-12-11T22%3A26%3A31.530Z%23%3Cissue%40example.com%3E",
				arrival: { channel: "gmail" },
				receivedAt: "2026-12-11T22:26:31.530Z",
			},
		});
	});

	it("keeps the older label for a save that never recorded its delivery, even when it has a subject", () => {
		expect(provenanceLabel({ kind: "email", senderEmail: "news@example.com", subject: "New Local Stories" })).toStrictEqual({
			label: "via news@example.com",
			iconSvg: iconSvg("envelope"),
		});
	});

	it("matches an assistant however it cased the name it registered under", () => {
		expect(provenanceLabel({ kind: "mcp", registeredName: "  chatgpt  " })).toEqual({
			label: "via ChatGPT",
			iconSvg: CLIENT_ICON_SVG.chatgpt,
		});
	});

	it("stays generic for an assistant it cannot recognise, so a client-supplied name is never rendered", () => {
		expect(provenanceLabel({ kind: "mcp", registeredName: "dyn-registered-mcp-client" })).toEqual({
			label: "via a connected app",
		});
	});
});

describe("provenanceTitle", () => {
	it("puts the sender address behind a newsletter name, so hover still reaches the address", () => {
		expect(provenanceTitle({ label: "via TLDR", sender: { name: "TLDR", address: "dan@tldr.tech" } })).toBe("dan@tldr.tech");
	});

	it("gives the whole label for a save with a source email, whose label may be cut and whose sender is in the panel", () => {
		expect(
			provenanceTitle({
				label: 'From the email "TLDR 2026-12-11"',
				sender: { name: "TLDR", address: "dan@tldr.tech" },
				sourceEmail: { href: "/inbox/issue", arrival: { channel: "gmail" }, receivedAt: "2026-12-11T22:26:31.530Z" },
			}),
		).toBe('From the email "TLDR 2026-12-11"');
	});

	it("repeats the label when it already shows everything there is to show", () => {
		expect([
			provenanceTitle({ label: "via news@example.com" }),
			provenanceTitle({ label: "via Email" }),
			provenanceTitle({ label: "via Chrome" }),
		]).toEqual(["via news@example.com", "via Email", "via Chrome"]);
	});
});

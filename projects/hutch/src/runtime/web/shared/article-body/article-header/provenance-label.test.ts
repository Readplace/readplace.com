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

	it("says who an email came from and which way it arrived, and points at that email", () => {
		const receivedAtMessageId = "2026-12-11T22:26:31.530Z#<issue@example.com>";
		const emailHref = "/inbox/2026-12-11T22%3A26%3A31.530Z%23%3Cissue%40example.com%3E";
		expect([
			provenanceLabel({
				kind: "email",
				senderEmail: "news@example.com",
				delivery: { channel: "inbox", receivedAtMessageId, inboxAddress: "inbox-abc123@read.place" },
			}),
			provenanceLabel({ kind: "email", senderEmail: "news@example.com", delivery: { channel: "gmail", receivedAtMessageId } }),
			provenanceLabel({ kind: "newsletter", name: "TLDR", senderEmail: "dan@tldr.tech", delivery: { channel: "gmail", receivedAtMessageId } }),
			provenanceLabel({ kind: "email", senderEmail: " ", delivery: { channel: "gmail", receivedAtMessageId } }),
		]).toEqual([
			{ label: "From news@example.com via Inbox Email inbox-abc123@read.place", iconSvg: iconSvg("envelope"), emailHref },
			{ label: "From news@example.com via Gmail Integration", iconSvg: iconSvg("envelope"), emailHref },
			{
				label: "From TLDR via Gmail Integration",
				iconSvg: iconSvg("envelope"),
				emailHref,
				sender: { name: "TLDR", address: "dan@tldr.tech" },
			},
			{ label: "via Email", iconSvg: iconSvg("envelope"), emailHref },
		]);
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

	it("repeats the label when it already shows everything there is to show", () => {
		expect([
			provenanceTitle({ label: "via news@example.com" }),
			provenanceTitle({ label: "via Email" }),
			provenanceTitle({ label: "via Chrome" }),
		]).toEqual(["via news@example.com", "via Email", "via Chrome"]);
	});
});

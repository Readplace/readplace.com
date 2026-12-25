import assert from "node:assert/strict";
import { findPopoverFocusGaps } from "@packages/web-test-harness";
import { parseHTML } from "linkedom";
import type { SourceEmail } from "../article-body/article-header/provenance-label";
import { renderSourceEmailPanel } from "./source-email-panel.component";

const SUBJECT = "[data-test-source-email-subject]";
const ARRIVAL = "[data-test-source-email-arrival]";
const OPEN_URL = "/inbox/issue-1?utm_source=queue-card&utm_medium=internal&utm_content=open-source-email";
const FROM_AN_INBOX: SourceEmail = {
	href: "/inbox/issue-1",
	subject: "Fwd: New Local Stories",
	from: { name: "The Example Weekly", address: "weekly@example.com" },
	arrival: { channel: "inbox", address: "inbox-abc123@read.place" },
	receivedAt: "2026-12-11T22:26:31.530Z",
};

function openPanel(sourceEmail: SourceEmail) {
	const html = renderSourceEmailPanel({ id: "panel", sourceEmail, openUrl: OPEN_URL });
	const { document } = parseHTML(html);
	const panel = document.querySelector("[data-test-source-email]");
	assert(panel, "the panel must be rendered");
	const textOf = (element: Element) => (element.textContent ?? "").trim();
	return {
		html,
		panel,
		one: (selector: string) => {
			const element = panel.querySelector(selector);
			assert(element, `${selector} must be rendered`);
			return element;
		},
		details: Array.from(panel.querySelectorAll("dt")).map((term) => {
			assert(term.nextElementSibling, "a term must be followed by its value");
			return [textOf(term), textOf(term.nextElementSibling)];
		}),
		name: () => {
			const labelledBy = panel.getAttribute("aria-labelledby");
			return Array.from(panel.querySelectorAll("[id]"))
				.filter((element) => element.id === labelledBy)
				.map(textOf);
		},
		elements: Array.from(panel.querySelectorAll("*")).map((element) => element.localName),
	};
}

describe("renderSourceEmailPanel", () => {
	it("shows the subject, how an inbox email arrived, its sender, its address and when it came", () => {
		const { one, details, name } = openPanel(FROM_AN_INBOX);

		expect(name()).toEqual(["Fwd: New Local Stories"]);
		expect(one(ARRIVAL).textContent).toBe("This article was saved from an email sent to your custom email.");
		expect(details).toEqual([
			["From", "The Example Weekly weekly@example.com"],
			["Sent to", "inbox-abc123@read.place"],
			["Received", "Dec 11, 2026, 22:26 UTC"],
		]);
		const received = one("[data-test-source-email-received]");
		expect([received.getAttribute("datetime"), received.getAttribute("data-local-time")]).toEqual(["2026-12-11T22:26:31.530Z", "datetime"]);
	});

	it("shows that a Gmail email arrived by the integration, and a sender without a name by its address", () => {
		const { one, details } = openPanel({ ...FROM_AN_INBOX, from: { address: "news@example.com" }, arrival: { channel: "gmail" } });

		expect(one(ARRIVAL).textContent).toBe("This article was saved from an email in your connected Gmail.");
		expect(details).toEqual([
			["From", "news@example.com"],
			["Arrived by", "Gmail Integration"],
			["Received", "Dec 11, 2026, 22:26 UTC"],
		]);
	});

	it("leaves the sender out when the email named none", () => {
		const { details } = openPanel({ ...FROM_AN_INBOX, from: undefined });

		expect(details.map(([term]) => term)).toEqual(["Sent to", "Received"]);
	});

	it("is named by the arrival sentence when the email had no subject", () => {
		const { name, elements } = openPanel({ ...FROM_AN_INBOX, subject: undefined });

		expect(name()).toEqual(["This article was saved from an email sent to your custom email."]);
		expect(elements.filter((element) => element === "p")).toEqual(["p"]);
	});

	it("opens the email through the link it was given", () => {
		const { one } = openPanel(FROM_AN_INBOX);

		const open = one("[data-test-source-email-open]");
		expect([open.textContent, open.getAttribute("href")]).toEqual(["Open email", OPEN_URL]);
	});

	it("shows a subject written as markup as text", () => {
		const subject = 'Fwd: "><img src=x onerror=alert(1)>';
		const { one, elements } = openPanel({ ...FROM_AN_INBOX, subject });

		expect(one(SUBJECT).textContent).toBe(subject);
		expect(elements).toEqual(["p", "p", "dl", "dt", "dd", "span", "dt", "dd", "dt", "dd", "time", "a"]);
	});

	it("is a dialog that moves focus to its one link when it opens", () => {
		const { html, panel } = openPanel(FROM_AN_INBOX);

		expect([panel.id, panel.getAttribute("popover"), panel.getAttribute("role")]).toEqual(["panel", "auto", "dialog"]);
		expect(findPopoverFocusGaps(html)).toEqual([]);
	});
});

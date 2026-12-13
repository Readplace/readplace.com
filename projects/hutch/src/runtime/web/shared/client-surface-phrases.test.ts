import assert from "node:assert/strict";
import { ADVERTISED_CLIENTS } from "@packages/supported-clients";
import { withReaderLocale } from "@packages/translations/reader-locale";
import {
	connectedAppsPhrase,
	fullPageCaptureAlternativesPhrase,
	fullPageCapturePhrase,
	saveSurfacesPhrase,
	saveSurfacesShortPhrase,
} from "./client-surface-phrases";

const ALL_PHRASES = [
	saveSurfacesPhrase(),
	saveSurfacesShortPhrase(),
	fullPageCapturePhrase(),
	fullPageCaptureAlternativesPhrase(),
	connectedAppsPhrase(),
];

describe("client surface phrases", () => {
	it("pins the welcome-email save-surfaces phrase", () => {
		assert.equal(saveSurfacesPhrase(), "your browser, your phone, or your AI assistant");
	});

	it("pins the queue empty-state save-surfaces phrase", () => {
		assert.equal(saveSurfacesShortPhrase(), "your browser, phone, or AI assistant");
	});

	it("pins the save-tip full-page-capture phrase", () => {
		assert.equal(fullPageCapturePhrase(), "the browser extension and the iPhone or Android app");
	});

	it("pins the reader-failed full-page-capture alternatives phrase", () => {
		assert.equal(fullPageCaptureAlternativesPhrase(), "the browser extension or the iPhone or Android app");
	});

	it("pins the reset-password connected-apps phrase", () => {
		assert.equal(connectedAppsPhrase(), "the browser extension, the iPhone or Android app, AI assistants, and the Obsidian plugin");
	});

	it("lists the queue empty-state save surfaces the way the reader's locale writes a list", () => {
		assert.equal(
			withReaderLocale("en-AU", () => saveSurfacesShortPhrase()),
			"your browser, phone or AI assistant",
		);
	});

	it("lists the connected apps the way the reader's locale writes a list", () => {
		assert.equal(
			withReaderLocale("en-AU", () => connectedAppsPhrase()),
			"the browser extension, the iPhone or Android app, AI assistants and the Obsidian plugin",
		);
	});

	it("never names a strict subset of a group's advertised clients", () => {
		const groups = new Set(ADVERTISED_CLIENTS.map((client) => client.group));
		for (const group of groups) {
			const members = ADVERTISED_CLIENTS.filter((client) => client.group === group);
			for (const phrase of ALL_PHRASES) {
				const named = members.filter((member) =>
					phrase.toLowerCase().includes(member.displayName.toLowerCase()),
				);
				assert.equal(
					named.length === 0 || named.length === members.length,
					true,
					`"${phrase}" names ${named.map((member) => member.displayName).join(", ")} but not the rest of the ${group} group`,
				);
			}
		}
	});
});

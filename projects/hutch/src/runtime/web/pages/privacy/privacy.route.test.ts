import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { ERRORS_LOG_GROUP_RETENTION_DAYS } from "../../../observability/events";
import { useTestServer } from "../../../test-app";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";

const useApp = useTestServer();

describe("GET /privacy", () => {
	it("should return 200 and HTML content", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");
		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/text\/html/);
	});

	it("returns markdown when Accept: text/markdown is sent", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server)
			.get("/privacy")
			.set("Accept", "text/markdown");

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toBe("text/markdown; charset=utf-8");
		expect(response.text).toMatch(/^# /);
	});

	it("tells a reader what a connected AI assistant can do with their readlist and how to cut it off", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Connected AI assistants");
		expect(response.text).toContain("A connected assistant can save one link or several at a time to your readlists, list what you have saved");
		expect(response.text).toContain("which assistant asked, and &mdash; when it saves links &mdash; the websites they point to.");
		expect(response.text).toContain("read a saved article's details, reader text and summary, look for quotes in its saved text, see which");
		expect(response.text).toContain("Readplace does not record what you typed to the assistant, the wording of its request, the quotes it looks for, or the full address of a saved link.");
		expect(response.text).toContain("A browser session an app opened can continue");
		expect(response.text).toContain("Sign an assistant out under");
		expect(response.text).toContain("on your Account page");
		expect(response.text).toContain("revokes its Readplace token");
		expect(response.text).toContain("list your readlists, create a readlist and add a saved article to one");
		expect(response.text).toContain("Resetting your password or deleting your account revokes all app grants. Changing your password revokes other grants and can preserve the grant associated with your current session.");
		const doc = new JSDOM(response.text).window.document;
		expect(Array.from(doc.querySelectorAll('.legal-page__section a[href^="/account"]')).map((link) => link.getAttribute("href"))).toEqual([
			"/account?utm_source=privacy&utm_medium=internal&utm_content=account-assistants#connected-apps",
			"/account?utm_source=privacy&utm_medium=internal&utm_content=account-rights",
			"/account?utm_source=privacy&utm_medium=internal&utm_content=account-delete",
		]);
	});

	it("lists what a connected app's sign-in records and where the reader sees it", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll(".legal-page__list li"), (item) => item.textContent);
		expect(items.filter((text) => text?.startsWith("Connected app sign-ins:"))).toEqual([
			"Connected app sign-ins: when you connect an app or an AI assistant, Readplace records your choice of Allow access and the version of the permission notice, the time you approved it, the browser and operating system you approved it from, and the city and country your network address pointed to at that moment. Your sign-in time, device and location show under Connected apps on your Account page and are deleted when that sign-in ends.",
		]);
	});

	it("says what a use from mainland China records and what it is kept for", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll("li"), (item) => item.textContent);
		expect(items).toContain("Mainland China use: the date and time Readplace first recorded your signed-in account being used from a network address in mainland China, or from the iOS app on a device whose App Store is set to mainland China. Readplace keeps it so that the emails it sends on its own about your saved or suggested articles leave out text written by an AI model. No city or network address is stored with it. It is deleted with your account.");
	});

	it("covers the iOS and Android apps and what they send", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("the website, the browser extensions, and the iOS and Android apps");
		expect(response.text).toContain("the app also sends the page as your device showed it");
		expect(response.text).toContain("keep a random id for each installation");
		expect(response.text).toContain("app sign-in diagnostics for a year");
	});

	it("lists the account-deletion steps publicly under a linkable anchor", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const section = doc.getElementById("delete-account");
		assert(section, "the deletion section must carry the delete-account anchor");
		expect(Array.from(section.querySelectorAll("ol li"), (item) => item.textContent)).toEqual([
			"Sign in and open your Account page. In the app, open Account.",
			"Under Danger zone, choose Delete account.",
			"Type delete my account permanently and confirm.",
		]);
		expect(section.textContent).toContain("unless another reader has saved the same page");
	});

	it("summarises the first-visit rule without showing controls when reporting is off", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");
		const section = new JSDOM(response.text).window.document.querySelector("#ad-measurement");
		assert(section, "the privacy page must carry the ad-measurement anchor");
		expect(Array.from(section.querySelectorAll("p"), (p) => p.textContent)).toEqual([
			"Readplace shares data through Meta’s server-side Conversions API to run ads only if you are in Australia and the first Readplace page you visit in this browser is the article-to-EPUB converter or the EPUB guide. Readplace may report that visit, and for up to 7 days after it may also tell Meta when your EPUB is ready, when you download it, when you create an account, and each time you open a Readplace page while signed out, but not which page. Each report includes your IP address, your browser’s user agent and, if you arrived from one of these ads, its click ID. It never includes your email address, the links you paste or the articles you read.",
		]);
		expect(section.querySelector("form, button")).toBeNull();
		expect(response.headers["cache-control"]).toContain("no-store");
		expect(response.text).not.toContain("does not use third-party analytics");
	});

	it("names the homepage experiment cookie among the first-party cookies", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("which version of the homepage you were shown during a test (1 year), the language you chose (1 year), and functional cookies");
	});

	it("says what newsletters send to an AI provider", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll(".legal-page__item-text"), (item) => item.textContent);
		expect(items.some((text) => text?.includes("For newsletters, each issue's subject, sender, link addresses and link text are sent to an AI provider to tell articles from ads and menus, and, for a readlist you described, what you wrote and the articles you kept in it or took out of it are sent with them to choose which fit."))).toBe(true);
	});

	it("says a saved issue's text goes to an AI provider, for a custom email and a Gmail sender alike", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll(".legal-page__item-text"), (item) => item.textContent);
		expect(items.some((text) => text?.includes("When a custom email or a Gmail sender is set to save the issue itself, each issue's text is sent to an AI provider to write its summary."))).toBe(true);
	});

	it("says what a Smart Readlist sends to an AI provider", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll(".legal-page__item-text"), (item) => item.textContent);
		expect(items.some((text) => text?.includes("For a Smart Readlist, what you wrote, the articles you kept in it or took out of it, and the address, title and excerpt of each article checked, with the sender of a saved newsletter issue, are sent to an AI provider to choose which fit."))).toBe(true);
	});

	it("says what Next read and Already read send to an AI provider", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(server).get("/privacy");

		expect(response.text).toContain("To suggest what to read next and what you have already read on the same subject, the title, site and description of an article you save and of your earlier saves, read and unread, are sent to an AI provider to choose which relate and say why.");
	});

	it("says AWS's transcription service may keep uploaded audio and video and store it outside Sydney", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Audio and video files you upload are transcribed by AWS's transcription service, which may keep them and their transcripts to improve its services, and may store that copy in an AWS region outside Sydney.");
	});

	it("says what happens to an account an app store reports as under 13", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Readplace is not directed at children under 13 and does not knowingly collect their personal information. When the Readplace app runs on a device whose app store reports that its user is under 13, Readplace signs that account out everywhere, stops it from using Readplace, and emails the account holder. Unless the holder confirms within 30 days that they are 13 or over, the account and its data are deleted. Readplace keeps a record that an account was paused for this reason until the account is unlocked or deleted.");
	});

	it("says that other readers can be shown a page a reader sends, and that one can be sent when an article is opened", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Other readers who save or open the same link can be shown that copy of the page or PDF, even if you could open it only because you were signed in to the site.");
		expect(response.text).toContain("when you open an article Readplace couldn’t get a readable copy of, the browser extension or app can load that page on your device and send Readplace a copy without asking first. If you’re signed in to that site, the copy can be the page as you see it signed in. Other readers who save or open the same link can be shown that copy too.");
	});

	it("says that usage events and connected-assistant records carry the account id and outlast the account", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("It uses this only to see which assistants work and where they fail. These records carry your account id and are kept indefinitely, like the usage events below.");
		expect(response.text).toContain("Usage events, which carry a visitor id, your account id once you’re signed in, and a hashed email rather than your address, are kept indefinitely.");
		expect(response.text).toContain("Usage events and records of calls from connected assistants are kept. Both carry your account id, and usage events carry a hashed email rather than your address. Some usage events also carry a code for an article that you, or an assistant you connected, opened or marked as read, so that part of your reading history is kept. When you open an article at a readplace.com/view address, the usage event keeps that address with your visitor id. If that was the first Readplace page you opened in that browser and you signed up within 30 days, the sign-up event keeps the address with your account id too.");
	});

	it("says that error records are kept for as long as the errors log group keeps them", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain(`Server logs are kept for 30 days, error records for ${ERRORS_LOG_GROUP_RETENTION_DAYS} days, app sign-in diagnostics for a year,`);
		expect(response.text).toContain(`Server logs are kept for up to 30 days, error records for up to ${ERRORS_LOG_GROUP_RETENTION_DAYS} days and app sign-in diagnostics for up to a year after deletion.`);
	});

	it("carries the date of its latest change", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Last updated: 1 January 2027");
	});

	it("lists a file a signed-in reader uploads among the data Readplace collects", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll("li"), (item) => item.textContent);
		expect(items).toContain("Files you upload: the book, audio or video file you send from the website or an app, its name and size, and what Readplace reads or makes from it: a book's title, authors and chapter titles, or a recording's length and transcript.");
	});

	it("lists a file uploaded before signing up among the data Readplace collects", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll("li"), (item) => item.textContent);
		expect(items).toContain("Files uploaded before signing up: the file, its name and size, and what Readplace reads from it: a book's title, authors and chapter titles, or an audio file's length.");
	});

	it("lists highlights kept before signing up among the data Readplace collects", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll("li"), (item) => item.textContent);
		expect(items).toContain("Highlights kept before signing up: the passages you highlight on a shared article, your notes on them, and the address of each article. They stay in your browser until you choose to create an account or log in, and are then sent to Readplace to add to that account.");
	});

	it("says what records Gmail imports and message updates keep, and how long the original copies stay", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Readplace keeps records of imports and Gmail message updates: your Gmail address, each sender's address, the Readplace addresses the messages are delivered to, the dates an import covers, identifiers of the messages, where each run stopped, and what happened to each message and when. Import unread messages also stores the original copy of each message it downloads and deletes that copy within 31 days, whether or not Gmail stays connected.");
	});

	it("says disconnecting Gmail deletes the import and mark-as-read records", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Disconnecting Gmail asks Google to remove the Readplace filter, revokes Readplace's access to your account and deletes the stored credentials, the discovered sender list, the six-hourly check's records and the import and mark-as-read records.");
	});

	it("says imported messages stay in the inbox after a disconnect, what an article saved from one keeps, and where to disconnect", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const paragraphs = Array.from(doc.querySelectorAll(".legal-page__section p"), (paragraph) => paragraph.textContent);
		expect(paragraphs.some((text) => text?.includes("Messages already imported or forwarded stay in your Readplace inbox after you disconnect, until you remove them with Newsletter Links Removal or delete your account. An article saved from one of those messages keeps the message's subject, sender and arrival time, which are deleted with the article, and with your account. To disconnect, open the From Gmail page and press Disconnect Gmail."))).toBe(true);
	});

	it("points the retention section at the Gmail section and states the backup window", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("What Readplace keeps from a connected Gmail account, and when it deletes each part, is set out under Connected Gmail accounts. How long your Send to Kindle address is kept is set out under Send to Kindle. Database backups keep a deleted record for up to 35 days.");
	});

	it("says what Send to Kindle stores, when a file goes to Amazon, and what deletes the address", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const section = Array.from(doc.querySelectorAll(".legal-page__section")).find(
			(candidate) => candidate.querySelector("h2")?.textContent === "Send to Kindle",
		);
		assert(section, "the privacy page must carry a Send to Kindle section");
		expect(section.textContent).toContain("Readplace stores that address so it can email an article's EPUB to your Kindle library.");
		expect(section.textContent).toContain("Readplace sends a file to Amazon only when you press Send to Kindle");
		expect(section.textContent).toContain("Amazon then holds the file under its own terms.");
		expect(section.textContent).toContain(
			"The address is deleted when you remove it on your Account page or when you delete your account, and your data export includes it.",
		);
		expect(response.text).toContain(
			"used only to email the EPUB of an article you ask Readplace to send to your Kindle.",
		);
		expect(response.text).toContain("and Amazon, when you send an article to your Kindle address.");
		expect(response.text).toContain("How long your Send to Kindle address is kept is set out under Send to Kindle.");
	});

	it("says how long a file uploaded before signing up is kept", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("A file you upload before signing up, with its name and what was read from it, is deleted within 4 days. Until you save it no account holds them, so you can't delete them sooner. Once you save it to your library, the file stays with your saved articles until you remove it; an audio or video file's transcript stays with it, and the transcription service's own copy of that transcript is deleted after 14 days, apart from the copy AWS may keep to improve its services, described under Where your data is stored.");
	});

	it("says the text read from an uploaded PDF is kept to avoid reading the same file twice, and when it is deleted", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("When you upload a PDF to your library, Readplace also keeps the text it read from that file so uploading the same file again does not read it twice, and deletes that text within 367 days, or sooner when you delete your account.");
	});

	it("says how long highlights sent before signing up are kept", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Highlights you send to Readplace before signing up, with their notes, are added to your account when you finish signing up or logging in, and are deleted then. If that doesn't happen within 24 hours, they can no longer be added, and they are deleted within a few days after that.");
	});

	it("names the cookie that holds the language the reader chose", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("the language you chose (1 year)");
	});

	it("names the cookie that holds highlights waiting for a new account", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("functional cookies for sign-in state, pending saves, highlights waiting to be added to your new account (24 hours), imports, extension detection, and banners you have dismissed.");
	});

	it("lists the optional display name among the account information Readplace keeps", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("the name you add on your Account page");
	});

	it("scopes the account-deletion claim to the saved list, highlights and notes, not the reading history or 'every saved article'", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("along with your saved list and your highlights and notes");
		expect(response.text).toContain("Deletion erases your account, your saved list, your newsletter inbox and forwarding addresses");
		expect(response.text).toContain('What is kept is listed under <a href="#delete-account">Deleting your account</a>.');
	});

	it("lists highlights and notes among the data Readplace collects", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll("li"), (item) => item.textContent);
		expect(items).toContain("Highlights and notes: the passages you highlight in the reader and any note you add to one, stored with your account. They appear in your reader's markdown and EPUB downloads and in your account data export.");
	});

	it("lists the reader's place in an article right after highlights and notes", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const items = Array.from(doc.querySelectorAll("li"), (item) => String(item.textContent));
		const highlights = items.findIndex((item) => item.startsWith("Highlights and notes:"));
		expect(items[highlights + 1]).toBe("Your place in an article: the first words of the paragraph where you stopped reading and its position in the article, so that the article opens there next time.");
	});

	it("says when the reader's place is deleted, straight before the server logs", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("that may lead to it. Your place in an article is deleted when you reach the end, when you remove the article from the last readlist that holds it, even if you later restore it, and with your account. It is kept when you choose Doesn't fit for a link on a newsletter's page in your Readplace inbox, even if that takes the article out of its last readlist. Server logs are kept for 30 days,");
	});

	it("says highlights, notes and the source email's details are deleted with the article and with the account", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const retention = Array.from(doc.querySelectorAll("p"), (p) => p.textContent).find((text) => text?.startsWith("Readplace keeps your account and saved articles"));
		expect(retention).toContain("Highlights and notes are deleted with the article, and with your account. So are the subject, sender, arrival time and receiving address Readplace keeps for an article saved from an email. When you remove articles with Bulk Action, Readplace keeps these for 30 days so you can restore the articles. It then deletes them, unless at that time one of your readlists holds the article, or holds a link Readplace has not been able to open yet that may lead to it.");
	});

	it("says the export carries highlights, notes and the reading place", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("You can export a list of your saved articles, with their highlights and notes and your place in them, at any time");
	});

	it("tells a disconnecting reader the forwarding address is theirs to remove", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("asks Google to remove the Readplace filter");
		expect(response.text).toContain("remove it yourself under Forwarding and POP/IMAP");
	});

	it("says removed newsletter links are held for 30 days and then deleted", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Newsletter links and issues you remove from your saved articles are held for 30 days, so you can restore them, and are then deleted. A removed issue's email leaves your Readplace inbox at once, and 30 days later it is deleted with everything stored for it: the original message, its rendered copy and images, its links and the issue saved from it.");
	});

	it("says what held mail Readplace stores, and that it outlives a disconnect but not the account", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Mail that Gmail forwards from a sender you have not mapped to a readlist is held: Readplace stores its sender, subject, arrival time, the Readplace address it was sent to and the original message, and does not show it in your inbox. Held mail stays stored after you disconnect Gmail and is deleted when you delete your account.");
		expect(response.text).toContain("Readplace stores the discovered sender names and email addresses (with, for a sender whose mail is forwarded to Readplace, the subject of that sender's latest message), your chosen forwarding mappings,");
	});

	it("says account deletion erases held mail with the Gmail data", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const section = doc.getElementById("delete-account");
		assert(section, "the deletion section must carry the delete-account anchor");
		expect(section.textContent).toContain("your Gmail connection and its stored data, held mail included,");
	});

	it("says in the Gmail section what imported and forwarded mail sends to an AI provider", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("handled like forwarded newsletters. That includes the processing described above: an imported or forwarded message's subject, sender, link addresses and link text are sent to an AI provider to tell articles from ads and menus and to choose which fit a readlist you described, and when you choose to save a sender's issues themselves, each issue's text is sent to an AI provider to write its summary.");
	});

	it("says what the Gmail read and modify permissions are used for", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		expect(response.text).toContain("Older connections may ask for permission to read Gmail when you choose Import unread messages.");
		expect(response.text).toContain("Connecting Gmail asks for permission to modify your email.");
		expect(response.text).toContain("It checks each original and, if it is still unread, marks it as read and adds the imported-to-readplace label");
		expect(response.text).toContain("Readplace never sends or deletes your email.");
	});

	it("commits Gmail data to Google's Limited Use requirements", async () => {
		const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const response = await request(server).get("/privacy");

		const doc = new JSDOM(response.text).window.document;
		const links = Array.from(doc.querySelectorAll("a"), (link) => ({ text: link.textContent, href: link.getAttribute("href") }));
		expect(links).toContainEqual({
			text: "Google API Services User Data Policy",
			href: "https://developers.google.com/terms/api-services-user-data-policy",
		});
		expect(response.text).toContain("including the Limited Use requirements");
		expect(response.text).toContain("does not use it to train AI models");
	});
});

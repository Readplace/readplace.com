import type { ConnectionTransport } from "puppeteer-core";
import { withholdRuntimeEnable } from "./withhold-runtime-enable";

function browserConnection() {
	const received: string[] = [];
	const close = jest.fn();
	const browser: ConnectionTransport = { send: (message) => received.push(message), close };
	return { browser, received, close };
}

describe("withholdRuntimeEnable", () => {
	it("answers Runtime.enable itself, so the page cannot see the browser is being driven", async () => {
		const { browser, received } = browserConnection();
		const client = withholdRuntimeEnable(browser);
		const answered = new Promise<string>((resolve) => {
			client.onmessage = resolve;
		});

		client.send(JSON.stringify({ id: 7, method: "Runtime.enable", sessionId: "page-1" }));

		expect(JSON.parse(await answered)).toEqual({ id: 7, sessionId: "page-1", result: {} });
		expect(received).toEqual([]);
	});

	it("passes every other command to the browser and every message back", () => {
		const { browser, received } = browserConnection();
		const client = withholdRuntimeEnable(browser);
		const messages: string[] = [];
		client.onmessage = (message) => messages.push(message);
		const navigate = JSON.stringify({ id: 8, method: "Page.navigate", params: { url: "https://example.test/" } });

		client.send(navigate);
		browser.onmessage?.('{"id":8,"result":{}}');

		expect(received).toEqual([navigate]);
		expect(messages).toEqual(['{"id":8,"result":{}}']);
	});

	it("closes with the browser, whichever side hangs up", () => {
		const { browser, close } = browserConnection();
		const client = withholdRuntimeEnable(browser);
		const hungUp = jest.fn();
		client.onclose = hungUp;

		browser.onclose?.();
		client.close();

		expect(hungUp).toHaveBeenCalledTimes(1);
		expect(close).toHaveBeenCalledTimes(1);
	});
});

import type { ConnectionTransport } from "puppeteer-core";
import { z } from "zod";

const CommandSchema = z.object({ id: z.number(), method: z.string(), sessionId: z.string().optional() });

export function withholdRuntimeEnable(browser: ConnectionTransport): ConnectionTransport {
	const client: ConnectionTransport = {
		send: (message) => {
			const { id, method, sessionId } = CommandSchema.parse(JSON.parse(message));
			if (method !== "Runtime.enable") {
				browser.send(message);
				return;
			}
			queueMicrotask(() => client.onmessage?.(JSON.stringify({ id, sessionId, result: {} })));
		},
		close: () => browser.close(),
	};
	browser.onmessage = (message) => client.onmessage?.(message);
	browser.onclose = () => client.onclose?.();
	return client;
}

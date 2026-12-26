import assert from "node:assert";
import { once } from "node:events";
import { connect, createServer, type Socket } from "node:net";
import { pipeline } from "node:stream";
import { createBlockedAddressLookup, createLiteralHostGuard, type IsBlockedAddress, type ResolveAll } from "@packages/crawl-article";
import type { Logger } from "@packages/logger";

export type DirectRoute = { server: string; stop: () => Promise<void> };
export type StartDirectRoute = () => Promise<DirectRoute>;

const NO_SIGN_IN = Buffer.from([5, 0]);
const CONNECTED = Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
const CONNECT_COMMAND = 1;
const HOST_NAME = 3;

function initTake(socket: Socket) {
	let held = Buffer.alloc(0);
	return async (length: number): Promise<Buffer> => {
		while (held.length < length) {
			const chunk: Buffer | null = socket.read();
			if (chunk === null) await once(socket, "readable");
			else held = Buffer.concat([held, chunk]);
		}
		const taken = held.subarray(0, length);
		held = held.subarray(length);
		return taken;
	};
}

export function initStartDirectRoute(deps: { resolve: ResolveAll; isBlocked: IsBlockedAddress; logger: Logger }): StartDirectRoute {
	const lookup = createBlockedAddressLookup(deps);
	const assertHostAllowed = createLiteralHostGuard({ isBlocked: deps.isBlocked });
	return async () => {
		const open = new Set<Socket>();
		const track = (socket: Socket) => {
			open.add(socket);
			socket.once("close", () => open.delete(socket));
		};
		const relay = async (client: Socket) => {
			let target: { host?: string; port?: number } = {};
			try {
				const take = initTake(client);
				const [, methodCount] = await take(2);
				await take(methodCount);
				client.write(NO_SIGN_IN);
				const [, command, , addressType, hostLength] = await take(5);
				assert.deepEqual([command, addressType], [CONNECT_COMMAND, HOST_NAME], "the browser asks to connect to a host by name");
				const host = (await take(hostLength)).toString("latin1");
				const port = (await take(2)).readUInt16BE();
				target = { host, port };
				assertHostAllowed(host);
				const origin = connect({ host, port, lookup, allowHalfOpen: true });
				track(origin);
				await once(origin, "connect");
				client.write(CONNECTED);
				const settled = () => undefined;
				pipeline(client, origin, settled);
				pipeline(origin, client, settled);
			} catch (error) {
				deps.logger.info("[render-page] connection not opened", { ...target, code: String(Reflect.get(Object(error), "code")), reason: String(error) });
				client.destroy();
			}
		};
		const server = createServer({ allowHalfOpen: true }, (client) => {
			track(client);
			client.on("error", () => client.destroy());
			relay(client);
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const address = server.address();
		assert(address !== null && typeof address === "object", "a listening server has an address");
		return {
			server: `socks5://127.0.0.1:${address.port}`,
			stop: async () => {
				for (const socket of open) socket.destroy();
				server.close();
				await once(server, "close");
			},
		};
	};
}

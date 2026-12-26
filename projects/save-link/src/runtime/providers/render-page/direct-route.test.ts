import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { connect, createServer, type Server, type Socket } from "node:net";
import { buffer } from "node:stream/consumers";
import type { ResolveAll } from "@packages/crawl-article";
import { Logger, noopLogger } from "@packages/logger";
import { type DirectRoute, initStartDirectRoute } from "./direct-route";

const GREETING = Buffer.from([5, 1, 0]);
const CONNECT_COMMAND = 1;
const BIND_COMMAND = 2;

const resolveTo = (...addresses: string[]): ResolveAll => (_hostname, _options, callback) =>
	callback(null, addresses.map((address) => ({ address, family: 4 })));

function portOf(server: Server): number {
	const address = server.address();
	assert(address !== null && typeof address === "object", "a listening server has an address");
	return address.port;
}

function hostRequest(params: { command: number; host: string; port: number }): Buffer {
	const port = Buffer.alloc(2);
	port.writeUInt16BE(params.port);
	return Buffer.concat([Buffer.from([5, params.command, 0, 3, params.host.length]), Buffer.from(params.host), port]);
}

async function receive(socket: Socket, length: number): Promise<Buffer> {
	for (;;) {
		const chunk: Buffer | null = socket.read(length);
		if (chunk !== null) return chunk;
		await once(socket, "readable");
	}
}

function closed(socket: Socket): Promise<void> {
	return new Promise((resolve) => {
		socket.on("error", () => undefined);
		socket.once("close", () => resolve());
		socket.resume();
	});
}

describe("initStartDirectRoute", () => {
	let origin: Server;
	let routes: DirectRoute[];
	let clients: Socket[];
	let logged: unknown[][];

	beforeEach(async () => {
		routes = [];
		clients = [];
		logged = [];
		origin = createServer();
		origin.listen(0, "127.0.0.1");
		await once(origin, "listening");
	});

	afterEach(async () => {
		for (const client of clients) client.destroy();
		await Promise.all(routes.map((route) => route.stop()));
		await new Promise((resolve) => origin.close(resolve));
	});

	const startRoute = async (resolve: ResolveAll): Promise<DirectRoute> => {
		const route = await initStartDirectRoute({
			resolve,
			isBlocked: (address) => address === "127.0.0.2",
			logger: Logger.from({ ...noopLogger, info: (...line) => logged.push(line) }),
		})();
		routes.push(route);
		return route;
	};

	const dial = async (route: DirectRoute): Promise<Socket> => {
		const { protocol, hostname, port } = new URL(route.server);
		assert.deepEqual({ protocol, hostname }, { protocol: "socks5:", hostname: "127.0.0.1" });
		const client = connect({ host: hostname, port: Number(port) });
		clients.push(client);
		await once(client, "connect");
		return client;
	};

	const greet = async (route: DirectRoute): Promise<Socket> => {
		const client = await dial(route);
		client.write(GREETING);
		assert.deepEqual([...(await receive(client, 2))], [5, 0]);
		return client;
	};

	const openThrough = async (route: DirectRoute): Promise<{ client: Socket; originSide: Socket }> => {
		const client = await greet(route);
		const accepted = once(origin, "connection");
		client.write(hostRequest({ command: CONNECT_COMMAND, host: "ferry.example", port: portOf(origin) }));
		assert.deepEqual([...(await receive(client, 10))], [5, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
		const [originSide] = await accepted;
		return { client, originSide };
	};

	const refusedLine = async (route: DirectRoute, request: { command: number; host: string; port: number }): Promise<unknown[][]> => {
		const client = await greet(route);
		client.write(hostRequest(request));
		await closed(client);
		return logged;
	};

	it("carries bytes both ways to a host the resolver allows", async () => {
		const { client, originSide } = await openThrough(await startRoute(resolveTo("127.0.0.1")));

		client.write("timetable?");
		assert.equal((await receive(originSide, 10)).toString(), "timetable?");
		originSide.write("22:40");
		assert.equal((await receive(client, 5)).toString(), "22:40");
	});

	it("refuses a name that resolves to a refused address", async () => {
		const route = await startRoute(resolveTo("127.0.0.2"));

		assert.deepEqual(await refusedLine(route, { command: CONNECT_COMMAND, host: "ferry.example", port: 443 }), [
			[
				"[render-page] connection not opened",
				{
					host: "ferry.example",
					port: 443,
					code: "EBLOCKEDADDRESS",
					reason: "Error: Refusing to connect to ferry.example: resolves to blocked address 127.0.0.2",
				},
			],
		]);
	});

	it("refuses a literal address the block rule names", async () => {
		const route = await startRoute(resolveTo("127.0.0.1"));

		assert.deepEqual(await refusedLine(route, { command: CONNECT_COMMAND, host: "127.0.0.2", port: portOf(origin) }), [
			[
				"[render-page] connection not opened",
				{
					host: "127.0.0.2",
					port: portOf(origin),
					code: "EBLOCKEDADDRESS",
					reason: "Error: Refusing to connect to 127.0.0.2: resolves to blocked address 127.0.0.2",
				},
			],
		]);
	});

	it("refuses a command other than connect, before it knows a host", async () => {
		const route = await startRoute(resolveTo("127.0.0.1"));

		const [[message, details]] = await refusedLine(route, { command: BIND_COMMAND, host: "ferry.example", port: portOf(origin) });

		assert.equal(message, "[render-page] connection not opened");
		assert(typeof details === "object" && details !== null, "the line carries details");
		assert.deepEqual(Object.keys(details), ["code", "reason"]);
		assert.equal(Reflect.get(details, "code"), "ERR_ASSERTION");
	});

	it("accepts a greeting sent one byte at a time", async () => {
		const client = await dial(await startRoute(resolveTo("127.0.0.1")));
		client.setNoDelay(true);

		for (const byte of GREETING) {
			client.write(Buffer.from([byte]));
			await new Promise((resolve) => setTimeout(resolve, 20));
		}

		assert.deepEqual([...(await receive(client, 2))], [5, 0]);
	});

	it("delivers a large body whole after the origin closes", async () => {
		const { client, originSide } = await openThrough(await startRoute(resolveTo("127.0.0.1")));
		const body = Buffer.alloc(5_000_000, "night ferry ");

		originSide.end(body);

		assert((await buffer(client)).equals(body), "every byte arrives");
	});

	it("closes the origin side when the browser resets", async () => {
		const { client, originSide } = await openThrough(await startRoute(resolveTo("127.0.0.1")));
		const originClosed = closed(originSide);

		client.resetAndDestroy();

		await originClosed;
		assert.equal(originSide.destroyed, true);
	});

	it("keeps serving after the browser resets while a host is still being looked up", async () => {
		const lookups = new EventEmitter();
		const slowLookupStarted = once(lookups, "slow.example");
		const route = await startRoute((hostname, options, callback) => {
			lookups.emit(hostname);
			if (hostname !== "slow.example") resolveTo("127.0.0.1")(hostname, options, callback);
		});
		const leaver = await greet(route);
		leaver.write(hostRequest({ command: CONNECT_COMMAND, host: "slow.example", port: portOf(origin) }));
		await slowLookupStarted;

		leaver.resetAndDestroy();

		const { client, originSide } = await openThrough(route);
		originSide.write("22:40");
		assert.equal((await receive(client, 5)).toString(), "22:40");
	});

	it("closes the browser side when the origin resets", async () => {
		const { client, originSide } = await openThrough(await startRoute(resolveTo("127.0.0.1")));
		const clientClosed = closed(client);

		originSide.resetAndDestroy();

		await clientClosed;
		assert.equal(client.destroyed, true);
	});

	it("ends open connections and a client that left mid-greeting when it stops", async () => {
		const route = await startRoute(resolveTo("127.0.0.1"));
		const { client, originSide } = await openThrough(route);
		const leaver = await dial(route);
		leaver.end(Buffer.from([5]));
		const allClosed = Promise.all([closed(client), closed(originSide), closed(leaver)]);

		await route.stop();
		routes = [];

		await allClosed;
		await assert.rejects(dial(route), { code: "ECONNREFUSED" });
	});

	it("names the cause when every address of a host refuses", async () => {
		const shut = createServer().listen(0, "127.0.0.1");
		await once(shut, "listening");
		const port = portOf(shut);
		await new Promise((resolve) => shut.close(resolve));
		const route = await startRoute(resolveTo("127.0.0.1", "127.0.0.1"));

		const [[message, details]] = await refusedLine(route, { command: CONNECT_COMMAND, host: "ferry.example", port });

		assert.equal(message, "[render-page] connection not opened");
		assert.partialDeepStrictEqual(details, { host: "ferry.example", port, code: "ECONNREFUSED" });
	});
});

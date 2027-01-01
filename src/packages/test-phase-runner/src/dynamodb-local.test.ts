import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { initStartDynamoDbLocal, type StartDynamoDbLocalDeps } from "./dynamodb-local";

const JAVA_HOME = "/opt/dynamodb-local";

class FakeProcess extends EventEmitter {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();

	kill() {
		setImmediate(() => this.emit("close", null, "SIGTERM"));
		return true;
	}
}

function fakeDeps(overrides: Partial<StartDynamoDbLocalDeps> = {}) {
	const child = new FakeProcess();
	const spawned: Parameters<StartDynamoDbLocalDeps["spawn"]>[] = [];
	const captured: Parameters<StartDynamoDbLocalDeps["capture"]>[] = [];
	const fetched: string[] = [];
	let clock = Date.parse("2027-01-02T00:00:00Z");
	const deps: StartDynamoDbLocalDeps = {
		spawn: (...call) => {
			spawned.push(call);
			return child;
		},
		capture: async (...call) => {
			captured.push(call);
			return { stdout: "127.0.0.1:49153\n" };
		},
		fetch: async (url) => {
			fetched.push(url);
			return new Response("{}", { status: 400 });
		},
		now: () => clock,
		wait: async (ms) => {
			clock += ms;
			await new Promise((resolve) => setImmediate(resolve));
		},
		...overrides,
	};
	return { deps, child, spawned, captured, fetched };
}

const neverFinishesWaiting = () => new Promise<void>(() => {});

describe("initStartDynamoDbLocal with Docker", () => {
	it("runs the pinned image on a loopback port that Docker picks, and answers with its address", async () => {
		const { deps, spawned, captured, fetched } = fakeDeps();

		const { endpoint } = await initStartDynamoDbLocal(deps)({ javaHome: undefined });

		assert.equal(endpoint, "http://127.0.0.1:49153");
		assert.deepEqual(fetched, [endpoint]);
		const container = spawned[0]?.[1][4];
		assert.match(container ?? "", /^dynamodb-local-[0-9a-f-]{36}$/);
		assert.deepEqual(spawned, [
			[
				"docker",
				[
					"run",
					"--rm",
					"--interactive",
					"--name",
					container,
					"--publish",
					"127.0.0.1::8000",
					"--entrypoint",
					"sh",
					"amazon/dynamodb-local:2.5.4@sha256:cf8cebd061f988628c02daff10fdb950a54478feff9c52f6ddf84710fe3c3906",
					"-c",
					"java -jar DynamoDBLocal.jar -inMemory -sharedDb -disableTelemetry & exec cat",
				],
				{ stdio: ["pipe", "pipe", "inherit"] },
			],
		]);
		assert.deepEqual(captured, [["docker", ["port", container, "8000/tcp"]]]);
	});

	it("gives each container a name of its own, so two runs on one machine never meet", async () => {
		const { deps, spawned } = fakeDeps();

		await initStartDynamoDbLocal(deps)({ javaHome: undefined });
		await initStartDynamoDbLocal(deps)({ javaHome: undefined });

		assert.notEqual(spawned[0]?.[1][4], spawned[1]?.[1][4]);
	});

	it("keeps asking while the container does not exist yet and until the database answers", async () => {
		const ports = [
			() => Promise.reject(new Error("Error response from daemon: No such container")),
			async () => ({ stdout: "127.0.0.1:49153\n" }),
			async () => ({ stdout: "127.0.0.1:49153\n" }),
		];
		const answers = [
			() => Promise.reject(new TypeError("fetch failed")),
			async () => new Response("{}", { status: 400 }),
		];
		const { deps } = fakeDeps({
			capture: () => {
				const port = ports.shift();
				assert(port, "the port must not be asked for again once the database has answered");
				return port();
			},
			fetch: () => {
				const answer = answers.shift();
				assert(answer, "the database must not be asked again once it has answered");
				return answer();
			},
		});

		const { endpoint } = await initStartDynamoDbLocal(deps)({ javaHome: undefined });

		assert.equal(endpoint, "http://127.0.0.1:49153");
		assert.deepEqual([ports, answers], [[], []]);
	});

	it("reports at once that Docker could not run the image", async () => {
		const { deps, child } = fakeDeps({
			capture: () => Promise.reject(new Error("Error response from daemon: No such container")),
			wait: neverFinishesWaiting,
		});

		const starting = initStartDynamoDbLocal(deps)({ javaHome: undefined });
		child.emit("close", 125, null);

		await assert.rejects(starting, /docker ended before DynamoDB Local was ready: 125/);
	});

	it("ends the container after 180 seconds and says why it was not ready", async () => {
		const refused = new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
		const { deps, child } = fakeDeps({ fetch: () => Promise.reject(refused) });
		const startedAt = deps.now();

		await assert.rejects(initStartDynamoDbLocal(deps)({ javaHome: undefined }), {
			message: "DynamoDB Local was not ready after 180 seconds",
			cause: refused,
		});

		assert.equal(deps.now() - startedAt, 180_000);
		assert.equal(child.stdin.writableEnded, true);
	});
});

describe("initStartDynamoDbLocal with Java", () => {
	it("runs the loopback class from the given folder and answers with the address once it has printed all of it", async () => {
		const { deps, child, spawned, captured, fetched } = fakeDeps();
		const printedWhileItWaits = ["Initializing DynamoDB Local\nhttp://127.0.0.1:418", "73\n"];
		const wait = async (ms: number) => {
			child.stdout.write(printedWhileItWaits.shift());
			await deps.wait(ms);
		};

		const { endpoint } = await initStartDynamoDbLocal({ ...deps, wait })({ javaHome: JAVA_HOME });

		assert.equal(endpoint, "http://127.0.0.1:41873");
		assert.deepEqual(fetched, ["http://127.0.0.1:41873"]);
		assert.deepEqual(spawned, [
			[
				"java",
				[
					"-Djava.library.path=/opt/dynamodb-local/DynamoDBLocal_lib",
					"-cp",
					"/opt/dynamodb-local:/opt/dynamodb-local/DynamoDBLocal.jar:/opt/dynamodb-local/DynamoDBLocal_lib/*",
					"LoopbackDynamoDB",
				],
				{ stdio: ["pipe", "pipe", "inherit"] },
			],
		]);
		assert.deepEqual(captured, []);
	});

	it("reports at once that Java is missing", async () => {
		const { deps, child } = fakeDeps({ wait: neverFinishesWaiting });

		const starting = initStartDynamoDbLocal(deps)({ javaHome: JAVA_HOME });
		child.emit("error", new Error("spawn java ENOENT"));
		child.emit("close", -2, null);

		await assert.rejects(starting, /java ended before DynamoDB Local was ready: Error: spawn java ENOENT/);
	});

	it("reports at once that the database ended early", async () => {
		const { deps, child } = fakeDeps({ wait: neverFinishesWaiting });

		const starting = initStartDynamoDbLocal(deps)({ javaHome: JAVA_HOME });
		child.emit("close", 1, null);

		await assert.rejects(starting, /java ended before DynamoDB Local was ready: 1/);
	});

	it("ends the database after 180 seconds and says that it printed no address", async () => {
		const { deps, child } = fakeDeps();
		const startedAt = deps.now();
		const signals: unknown[] = [];
		child.once("close", (_code, signal) => signals.push(signal));

		await assert.rejects(initStartDynamoDbLocal(deps)({ javaHome: JAVA_HOME }), (error: Error) => {
			assert.equal(error.message, "DynamoDB Local was not ready after 180 seconds");
			assert.match(String(error.cause), /it has not printed its address/);
			return true;
		});

		assert.equal(deps.now() - startedAt, 180_000);
		assert.deepEqual(signals, ["SIGTERM"]);
	});
});

describe.each([
	{ way: "Docker", javaHome: undefined },
	{ way: "Java", javaHome: JAVA_HOME },
])("stop with $way", ({ javaHome }) => {
	async function startedDatabase() {
		const { deps, child } = fakeDeps();
		child.stdout.write("http://127.0.0.1:41873\n");
		return { child, ...(await initStartDynamoDbLocal(deps)({ javaHome })) };
	}

	it("closes the input, which stays open until then, and waits for the end", async () => {
		const { child, stop } = await startedDatabase();
		const order: string[] = [];
		assert.equal(child.stdin.writableEnded, false);

		const stopping = stop().then(() => order.push("stopped"));
		assert.equal(child.stdin.writableEnded, true);
		await new Promise((resolve) => setImmediate(resolve));
		order.push("ended");
		child.emit("close", 0, null);
		await stopping;

		assert.deepEqual(order, ["ended", "stopped"]);
	});

	it.each([
		{ code: 1, signal: null, status: "1" },
		{ code: null, signal: "SIGKILL", status: "SIGKILL" },
	])("reports a process that ended with $status", async ({ code, signal, status }) => {
		const { child, stop } = await startedDatabase();

		const stopping = stop();
		child.emit("close", code, signal);

		await assert.rejects(stopping, new RegExp(`DynamoDB Local ended with an error: ${status}`));
	});
});

import assert from "node:assert";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { delimiter, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

const IMAGE = "amazon/dynamodb-local:2.5.4@sha256:cf8cebd061f988628c02daff10fdb950a54478feff9c52f6ddf84710fe3c3906";
const READY_WITHIN_SECONDS = 180;
const ASK_AGAIN_AFTER_MS = 500;
const ANSWER_WITHIN_MS = 2_000;

interface DatabaseProcess {
	stdin: Pick<Writable, "end">;
	stdout: Pick<Readable, "on">;
	kill(): boolean;
	once(event: "error", listener: (error: Error) => void): unknown;
	once(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
}

export interface StartDynamoDbLocalDeps {
	spawn: (command: string, args: string[], options: { stdio: ["pipe", "pipe", "inherit"] }) => DatabaseProcess;
	capture: (command: string, args: string[]) => Promise<{ stdout: string }>;
	fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
	now: () => number;
	wait: (ms: number) => Promise<void>;
}

export const defaultStartDynamoDbLocalDeps: StartDynamoDbLocalDeps = {
	spawn,
	capture: promisify(execFile),
	fetch,
	now: Date.now,
	wait: setTimeout,
};

interface Launch {
	command: string;
	args: string[];
	findEndpoint: (printed: string) => Promise<string>;
}

function withJava(javaHome: string): Launch {
	const libraries = join(javaHome, "DynamoDBLocal_lib");
	const classpath = [javaHome, join(javaHome, "DynamoDBLocal.jar"), join(libraries, "*")].join(delimiter);
	return {
		command: "java",
		args: [`-Djava.library.path=${libraries}`, "-cp", classpath, "LoopbackDynamoDB"],
		findEndpoint: async (printed) => {
			const address = /^http:\/\/127\.0\.0\.1:\d+(?=\r?\n)/m.exec(printed);
			assert(address, "it has not printed its address");
			return address[0];
		},
	};
}

function withDocker(capture: StartDynamoDbLocalDeps["capture"]): Launch {
	const container = `dynamodb-local-${randomUUID()}`;
	return {
		command: "docker",
		args: [
			"run",
			"--rm",
			"--interactive",
			"--name",
			container,
			"--publish",
			"127.0.0.1::8000",
			"--entrypoint",
			"sh",
			IMAGE,
			"-c",
			"java -jar DynamoDBLocal.jar -inMemory -sharedDb -disableTelemetry & exec cat",
		],
		findEndpoint: async () => {
			const { stdout } = await capture("docker", ["port", container, "8000/tcp"]);
			return `http://${stdout.trim()}`;
		},
	};
}

export function initStartDynamoDbLocal(deps: StartDynamoDbLocalDeps) {
	return async (input: { javaHome: string | undefined }): Promise<{ endpoint: string; stop: () => Promise<void> }> => {
		const { command, args, findEndpoint } = input.javaHome ? withJava(input.javaHome) : withDocker(deps.capture);
		const database = deps.spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
		let printed = "";
		database.stdout.on("data", (chunk) => {
			printed += chunk;
		});
		const ended = new Promise<Error | NodeJS.Signals | number | null>((resolve) => {
			database.once("error", resolve);
			database.once("close", (code, signal) => resolve(signal ?? code));
		});

		async function stop() {
			database.stdin.end();
			const status = await ended;
			assert(status === 0, `DynamoDB Local ended with an error: ${status}`);
		}

		const readyBy = deps.now() + READY_WITHIN_SECONDS * 1000;
		for (;;) {
			try {
				const endpoint = await findEndpoint(printed);
				const answer = await deps.fetch(endpoint, { signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });
				await answer.arrayBuffer();
				return { endpoint, stop };
			} catch (reason) {
				const status = await Promise.race([ended, deps.wait(ASK_AGAIN_AFTER_MS)]);
				assert(status === undefined, `${command} ended before DynamoDB Local was ready: ${status}`);
				if (deps.now() < readyBy) continue;
				database.stdin.end();
				database.kill();
				await ended;
				throw new Error(`DynamoDB Local was not ready after ${READY_WITHIN_SECONDS} seconds`, { cause: reason });
			}
		}
	};
}

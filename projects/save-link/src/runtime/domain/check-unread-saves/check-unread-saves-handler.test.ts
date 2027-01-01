import assert from "node:assert/strict";
import { UnreadCheckRunIdSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { CheckUnreadSavesCommand, UnreadSavesCheckProgressedEvent } from "@packages/infra-components";
import { Logger, noopLogger } from "@packages/logger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initCheckUnreadSavesHandler } from "./check-unread-saves-handler";

const USER = UserIdSchema.parse("user-a");
const RUN = UnreadCheckRunIdSchema.parse("0b7f8a52-3c1e-4b8e-9b54-0f6c2f1d7a11");
const MESSAGE = { userId: USER, runId: RUN, generation: 3 };

type HandlerDeps = Parameters<typeof initCheckUnreadSavesHandler>[0];

function harness(steps: Partial<Pick<HandlerDeps, "runStep" | "stopRun">> = {}) {
	const ran: unknown[] = [];
	const stopped: unknown[] = [];
	const errors: unknown[][] = [];
	const handler = initCheckUnreadSavesHandler({
		runStep: async (message, receipt) => {
			ran.push({ message, receipt });
			await steps.runStep?.(message, receipt);
		},
		stopRun: async (message) => {
			stopped.push(message);
			await steps.stopRun?.(message);
		},
		logger: Logger.from({ ...noopLogger, error: (...line) => void errors.push(line) }),
	});
	const receive = (params: { detailType: string; detail: unknown; receiveCount: number }) => {
		const body = JSON.stringify({ "detail-type": params.detailType, detail: params.detail });
		const event = buildSqsEvent([{ messageId: "message-1", body }]);
		event.Records[0].attributes.ApproximateReceiveCount = String(params.receiveCount);
		return handler(event, buildLambdaContext(), () => {});
	};
	return { ran, stopped, errors, receive };
}

describe("initCheckUnreadSavesHandler", () => {
	it("runs one step for the command and for the progressed event", async () => {
		for (const { detailType } of [CheckUnreadSavesCommand, UnreadSavesCheckProgressedEvent]) {
			const { ran, stopped, receive } = harness();

			const response = await receive({ detailType, detail: MESSAGE, receiveCount: 2 });

			assert.deepEqual(response, { batchItemFailures: [] }, detailType);
			assert.deepEqual(ran, [{ message: MESSAGE, receipt: { messageId: "message-1", receiveCount: 2 } }], detailType);
			assert.deepEqual(stopped, [], detailType);
		}
	});

	it("stops the check on the last receive and still fails the record", async () => {
		const outage = new Error("the model answered none of the step's 10 calls");
		const { stopped, errors, receive } = harness({ runStep: () => Promise.reject(outage) });
		const failed = { batchItemFailures: [{ itemIdentifier: "message-1" }] };
		const { detailType } = UnreadSavesCheckProgressedEvent;

		assert.deepEqual(await receive({ detailType, detail: MESSAGE, receiveCount: 3 }), failed);
		assert.deepEqual(stopped, []);

		assert.deepEqual(await receive({ detailType, detail: MESSAGE, receiveCount: 4 }), failed);
		assert.deepEqual(stopped, [MESSAGE]);
		const line = ["[check-unread-saves] record failed", { messageId: "message-1", error: outage }];
		assert.deepEqual(errors, [line, line]);
	});

	it("still fails the record when the check cannot be stopped", async () => {
		const outage = new Error("the step failed");
		const refused = new Error("the stop was not written");
		const { errors, receive } = harness({
			runStep: () => Promise.reject(outage),
			stopRun: () => Promise.reject(refused),
		});

		const response = await receive({
			detailType: CheckUnreadSavesCommand.detailType,
			detail: MESSAGE,
			receiveCount: 4,
		});

		assert.deepEqual(response, { batchItemFailures: [{ itemIdentifier: "message-1" }] });
		assert.deepEqual(errors, [
			["[check-unread-saves] record failed", { messageId: "message-1", error: outage }],
			["[check-unread-saves] check not stopped", { messageId: "message-1", error: refused }],
		]);
	});

	it("fails a record it cannot parse without stopping a check", async () => {
		const { ran, stopped, errors, receive } = harness();

		const response = await receive({
			detailType: CheckUnreadSavesCommand.detailType,
			detail: { userId: USER },
			receiveCount: 4,
		});

		assert.deepEqual(response, { batchItemFailures: [{ itemIdentifier: "message-1" }] });
		assert.deepEqual({ ran, stopped }, { ran: [], stopped: [] });
		assert.deepEqual(errors.map(([message]) => message), ["[check-unread-saves] record failed"]);
	});
});

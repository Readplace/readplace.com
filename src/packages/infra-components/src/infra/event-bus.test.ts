import assert from "node:assert/strict";
import * as pulumi from "@pulumi/pulumi";
import { EventBus, type RuleTarget } from "./event-bus";

type RecordedResource = { type: string; name: string; inputs: Record<string, unknown> };

const ACCOUNT = "123456789012";
const QUEUE_ARN = `arn:aws:sqs:ap-southeast-2:${ACCOUNT}:media-release-q`;
const SHARED_DLQ_ARN = `arn:aws:sqs:ap-southeast-2:${ACCOUNT}:hutch-shared-dlq`;
const OWN_DLQ_ARN = `arn:aws:sqs:ap-southeast-2:${ACCOUNT}:media-release-dlq`;
const OWN_DLQ_URL = `https://sqs.ap-southeast-2.amazonaws.com/${ACCOUNT}/media-release-dlq`;

const LinkDequeued = { name: "link-dequeued", source: "hutch.save-article", detailType: "LinkDequeued" };
const ReleaseHeldUpload = { name: "release-held-upload", source: "hutch.user-data-jobs", detailType: "ReleaseHeldUploadCommand" };
const PRIVATE_ITEMS = { url: [{ prefix: "https://private.example/" }] };

function ruleArn(resourceName: string): string {
	return `arn:aws:events:ap-southeast-2:${ACCOUNT}:rule/${resourceName}`;
}

function recordResources(): RecordedResource[] {
	const resources: RecordedResource[] = [];
	pulumi.runtime.setMocks(
		{
			newResource: (args) => {
				resources.push({ type: args.type, name: args.name, inputs: args.inputs });
				return { id: `${args.name}-id`, state: { ...args.inputs, arn: ruleArn(args.name) } };
			},
			call: (args) => args.inputs,
		},
		"project",
		"stack",
		true,
	);
	return resources;
}

async function resourcesRegistered(resources: RecordedResource[], count: number): Promise<void> {
	for (let turn = 0; turn < 100 && resources.length < count; turn++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
	assert.equal(resources.length, count);
}

function inputsOf(resources: RecordedResource[], name: string): Record<string, unknown> {
	const resource = resources.find((candidate) => candidate.name === name);
	assert(resource, `no resource named ${name}`);
	return resource.inputs;
}

function namesOfType(resources: RecordedResource[], type: string): string[] {
	return resources.filter((resource) => resource.type === type).map((resource) => resource.name).sort();
}

function admittedBy(resources: RecordedResource[], policyName: string): { queue: unknown; rules: unknown } {
	const [statement] = JSON.parse(String(inputsOf(resources, policyName).policy)).Statement;
	return { queue: statement.Resource, rules: statement.Condition.ArnEquals["aws:SourceArn"] };
}

function queueOnSharedDlq(): RuleTarget {
	return {
		queueArn: pulumi.output(QUEUE_ARN),
		queueUrl: pulumi.output(`https://sqs.ap-southeast-2.amazonaws.com/${ACCOUNT}/media-release-q`),
		dlqArn: pulumi.output(SHARED_DLQ_ARN),
		ownDlq: undefined,
	};
}

function queueWithOwnDlq(): RuleTarget {
	return {
		...queueOnSharedDlq(),
		dlqArn: pulumi.output(OWN_DLQ_ARN),
		ownDlq: {
			arn: pulumi.output(OWN_DLQ_ARN),
			url: pulumi.output(OWN_DLQ_URL),
			name: pulumi.output("media-release-dlq"),
			alarmTopicArn: pulumi.output(`arn:aws:sns:ap-southeast-2:${ACCOUNT}:media-release-dlq-topic`),
		},
	};
}

function bus(): EventBus {
	return EventBus.fromExisting({
		eventBusName: "hutch-event-bus",
		eventBusArn: `arn:aws:events:ap-southeast-2:${ACCOUNT}:event-bus/hutch-event-bus`,
	});
}

describe("EventBus", () => {
	it("gives a queue one policy that admits every rule of the call, when only one event is filtered", async () => {
		const resources = recordResources();

		const eventBus: EventBus = bus();
		eventBus.subscribeAll(
			[{ ...LinkDequeued, name: "hutch-media-release", detail: PRIVATE_ITEMS }, ReleaseHeldUpload],
			queueOnSharedDlq(),
			{ name: "hutch-media-release" },
		);
		await resourcesRegistered(resources, 5);

		assert.deepEqual(namesOfType(resources, "aws:sqs/queuePolicy:QueuePolicy"), ["hutch-media-release-queue-policy"]);
		assert.deepEqual(admittedBy(resources, "hutch-media-release-queue-policy"), {
			queue: QUEUE_ARN,
			rules: [ruleArn("hutch-media-release-rule"), ruleArn("release-held-upload-rule")],
		});
		assert.deepEqual(
			[
				inputsOf(resources, "hutch-media-release-rule").eventPattern,
				inputsOf(resources, "release-held-upload-rule").eventPattern,
			],
			[
				JSON.stringify({ source: ["hutch.save-article"], "detail-type": ["LinkDequeued"], detail: PRIVATE_ITEMS }),
				JSON.stringify({ source: ["hutch.user-data-jobs"], "detail-type": ["ReleaseHeldUploadCommand"] }),
			],
		);
	});

	it("sends each rule's matches to the queue and its failed deliveries to the dead-letter queue", async () => {
		const resources = recordResources();

		const eventBus: EventBus = bus();
		eventBus.subscribeAll([LinkDequeued, ReleaseHeldUpload], queueOnSharedDlq(), { name: "media-release" });
		await resourcesRegistered(resources, 5);

		assert.deepEqual(inputsOf(resources, "release-held-upload-target"), {
			targetId: "release-held-upload-target",
			rule: "release-held-upload-rule",
			eventBusName: "hutch-event-bus",
			arn: QUEUE_ARN,
			deadLetterConfig: { arn: SHARED_DLQ_ARN },
		});
	});

	it("refuses a second subscription on a queue that already has its policy, before it creates anything", async () => {
		const resources = recordResources();
		const eventBus: EventBus = bus();
		const target = queueOnSharedDlq();
		eventBus.subscribe(LinkDequeued, target, { name: "hutch-media-release", detail: PRIVATE_ITEMS });
		await resourcesRegistered(resources, 3);

		const subscribeAgain = (queue: RuleTarget) => eventBus.subscribeAll([ReleaseHeldUpload], queue, { name: "media-release" });

		assert.throws(
			// @ts-expect-error
			() => eventBus.subscribe(ReleaseHeldUpload, target),
			/release-held-upload: this queue already has its EventBridge policy: list every event in one subscribeAll call that keeps the first call's name/,
		);
		assert.throws(() => subscribeAgain(target), /media-release: this queue already has its EventBridge policy/);

		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(resources.map((resource) => resource.name).sort(), [
			"hutch-media-release-queue-policy",
			"hutch-media-release-rule",
			"hutch-media-release-target",
		]);
	});

	it("names a single subscription's rule and policy after the event, with its filter", async () => {
		const resources = recordResources();

		const eventBus: EventBus = bus();
		eventBus.subscribe(LinkDequeued, queueOnSharedDlq(), { detail: PRIVATE_ITEMS });
		await resourcesRegistered(resources, 3);

		assert.equal(
			inputsOf(resources, "link-dequeued-rule").eventPattern,
			JSON.stringify({ source: ["hutch.save-article"], "detail-type": ["LinkDequeued"], detail: PRIVATE_ITEMS }),
		);
		assert.deepEqual(admittedBy(resources, "link-dequeued-queue-policy"), {
			queue: QUEUE_ARN,
			rules: ruleArn("link-dequeued-rule"),
		});
	});

	it("admits the same rules on the queue's own dead-letter queue", async () => {
		const resources = recordResources();

		const eventBus: EventBus = bus();
		eventBus.subscribeAll([LinkDequeued, ReleaseHeldUpload], queueWithOwnDlq(), { name: "media-release" });
		await resourcesRegistered(resources, 6);

		assert.deepEqual(admittedBy(resources, "media-release-dlq-policy"), {
			queue: OWN_DLQ_ARN,
			rules: [ruleArn("link-dequeued-rule"), ruleArn("release-held-upload-rule")],
		});
		assert.equal(inputsOf(resources, "media-release-dlq-policy").queueUrl, OWN_DLQ_URL);
	});

	it("keeps a retiring subscription's policies declared with the merged policy, so neither write narrows the queue", async () => {
		const resources = recordResources();

		const eventBus: EventBus = bus();
		eventBus.subscribeAll([LinkDequeued, ReleaseHeldUpload], queueWithOwnDlq(), {
			name: "hutch-media-release",
			retiringPolicyNames: ["release-held-upload"],
		});
		await resourcesRegistered(resources, 8);

		assert.deepEqual(namesOfType(resources, "aws:sqs/queuePolicy:QueuePolicy"), [
			"hutch-media-release-dlq-policy",
			"hutch-media-release-queue-policy",
			"release-held-upload-dlq-policy",
			"release-held-upload-queue-policy",
		]);
		assert.deepEqual(
			inputsOf(resources, "release-held-upload-queue-policy"),
			inputsOf(resources, "hutch-media-release-queue-policy"),
		);
		assert.deepEqual(
			inputsOf(resources, "release-held-upload-dlq-policy"),
			inputsOf(resources, "hutch-media-release-dlq-policy"),
		);
	});
});

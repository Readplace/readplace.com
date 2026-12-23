import assert from "node:assert";
import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { type DetailFilter, eventPatternFor } from "./event-pattern";
import type { SqsBackedLambda } from "./sqs-backed-lambda";

export type RuleTarget = Pick<SqsBackedLambda, "queueArn" | "queueUrl" | "dlqArn" | "ownDlq">;

type Message = { name: string; source: string; detailType: string };

type PolicyWritten = { readonly __eventBridgePolicy: "written" };

type OnlyForAQueueWithoutPolicy<T> = T extends PolicyWritten
	? { "this queue already has its EventBridge policy: list every event in one subscribeAll call that keeps the first call's name": never }
	: unknown;

const queuesWithPolicy = new WeakSet<RuleTarget["queueUrl"]>();

export class EventBus {
	public readonly eventBusName: pulumi.Output<string>;
	public readonly eventBusArn: pulumi.Output<string>;

	private constructor(
		eventBusName: pulumi.Output<string>,
		eventBusArn: pulumi.Output<string>,
	) {
		this.eventBusName = eventBusName;
		this.eventBusArn = eventBusArn;
	}

	static create(name: string, args?: { eventBusName?: string }): EventBus {
		const bus = new aws.cloudwatch.EventBus(`${name}-event-bus`, {
			name: args?.eventBusName,
		});
		return new EventBus(bus.name, bus.arn);
	}

	static fromExisting(args: {
		eventBusName: pulumi.Input<string>;
		eventBusArn: pulumi.Input<string>;
	}): EventBus {
		return new EventBus(
			pulumi.output(args.eventBusName),
			pulumi.output(args.eventBusArn),
		);
	}

	static fromPlatformStack(config: pulumi.Config): EventBus {
		const platformStackName = config.require("platformStack");
		const stack = new pulumi.StackReference(platformStackName);
		const eventBusName = stack.requireOutput("hutchEventBusName").apply(String);
		const eventBusArn = stack.requireOutput("hutchEventBusArn").apply(String);
		return EventBus.fromExisting({ eventBusName, eventBusArn });
	}

	grantPublish(lambda: { name: string; role: aws.iam.Role }): void {
		const resourceName = `${lambda.name}-eventbridge-publish-pol`;
		new aws.iam.RolePolicy(resourceName, {
			name: resourceName,
			role: lambda.role.name,
			policy: pulumi.output(this.eventBusArn).apply((arn) =>
				JSON.stringify({
					Version: "2012-10-17",
					Statement: [{
						Effect: "Allow",
						Action: ["events:PutEvents"],
						Resource: [arn],
					}],
				}),
			),
		});
	}

	subscribe<T extends RuleTarget>(
		event: Message & OnlyForAQueueWithoutPolicy<T>,
		target: T,
		opts?: { name?: string; detail?: DetailFilter },
	): asserts target is T & PolicyWritten {
		const base = opts?.name ?? event.name;
		this.writeRulesAndPolicy(
			[{ name: base, source: event.source, detailType: event.detailType, detail: opts?.detail }],
			target,
			{ name: base },
		);
	}

	subscribeAll<T extends RuleTarget>(
		events: ReadonlyArray<Message & { detail?: DetailFilter }> & OnlyForAQueueWithoutPolicy<T>,
		target: T,
		opts: { name: string; retiringPolicyNames?: readonly string[] },
	): asserts target is T & PolicyWritten {
		this.writeRulesAndPolicy(events, target, opts);
	}

	private writeRulesAndPolicy(
		events: ReadonlyArray<Message & { detail?: DetailFilter }>,
		target: RuleTarget,
		opts: { name: string; retiringPolicyNames?: readonly string[] },
	): void {
		assert(
			!queuesWithPolicy.has(target.queueUrl),
			`${opts.name}: this queue already has its EventBridge policy: list every event in one subscribeAll call that keeps the first call's name`,
		);
		queuesWithPolicy.add(target.queueUrl);

		const ruleArns = events.map((event) => {
			const rule = new aws.cloudwatch.EventRule(`${event.name}-rule`, {
				name: `${event.name}-rule`,
				eventBusName: this.eventBusName,
				eventPattern: eventPatternFor({
					source: event.source,
					detailType: event.detailType,
					detail: event.detail,
				}),
			});

			new aws.cloudwatch.EventTarget(`${event.name}-target`, {
				targetId: `${event.name}-target`,
				rule: rule.name,
				eventBusName: this.eventBusName,
				arn: target.queueArn,
				deadLetterConfig: { arn: target.dlqArn },
			});

			return rule.arn;
		});
		const retiringPolicyNames = opts.retiringPolicyNames ?? [];

		const queuePolicy = {
			queueUrl: target.queueUrl,
			policy: pulumi
				.all([target.queueArn, pulumi.all(ruleArns)])
				.apply(([queueArn, arns]) => allowRulesToSend(queueArn, arns)),
		};
		new aws.sqs.QueuePolicy(`${opts.name}-queue-policy`, queuePolicy);
		for (const retiringName of retiringPolicyNames) {
			new aws.sqs.QueuePolicy(`${retiringName}-queue-policy`, queuePolicy, { retainOnDelete: true });
		}

		const ownDlq = target.ownDlq;
		if (ownDlq) {
			const dlqPolicy = {
				queueUrl: ownDlq.url,
				policy: pulumi
					.all([ownDlq.arn, pulumi.all(ruleArns)])
					.apply(([dlqArn, arns]) => allowRulesToSend(dlqArn, arns)),
			};
			new aws.sqs.QueuePolicy(`${opts.name}-dlq-policy`, dlqPolicy);
			for (const retiringName of retiringPolicyNames) {
				new aws.sqs.QueuePolicy(`${retiringName}-dlq-policy`, dlqPolicy, { retainOnDelete: true });
			}
		}
	}
}

export function allowRulesToSend(queueArn: string, ruleArns: string[]): string {
	return JSON.stringify({
		Version: "2012-10-17",
		Statement: [
			{
				Effect: "Allow",
				Principal: { Service: "events.amazonaws.com" },
				Action: "sqs:SendMessage",
				Resource: queueArn,
				Condition: {
					ArnEquals: {
						"aws:SourceArn": ruleArns.length === 1 ? ruleArns[0] : ruleArns,
					},
				},
			},
		],
	});
}

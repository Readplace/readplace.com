import assert from "node:assert/strict";
import * as pulumi from "@pulumi/pulumi";
import { z } from "zod";
import { createUnreadSavesCheckLambda } from "./unread-saves-check-lambda";

type RecordedResource = { type: string; name: string; inputs: Record<string, unknown>; state: Record<string, unknown> };

const ACCOUNT = "123456789012";
const ARTICLES_TABLE_ARN = `arn:aws:dynamodb:ap-southeast-2:${ACCOUNT}:table/hutch-articles-staging-a1b2c3d`;
const USER_ARTICLES_TABLE_ARN = `arn:aws:dynamodb:ap-southeast-2:${ACCOUNT}:table/hutch-user-articles-staging-d4e5f6a`;
const SUBSCRIPTION_PROVIDERS_TABLE_ARN = `arn:aws:dynamodb:ap-southeast-2:${ACCOUNT}:table/hutch-subscription-providers-staging-0a1b2c3`;
const SAVED_AT_INDEX_ARN = `${USER_ARTICLES_TABLE_ARN}/index/userId-savedAt-index`;
const WRITE_ACTIONS = ["dynamodb:UpdateItem", "dynamodb:PutItem", "dynamodb:DeleteItem", "dynamodb:BatchWriteItem"];

function recordResources(): RecordedResource[] {
	const resources: RecordedResource[] = [];
	pulumi.runtime.setAllConfig({ "aws:region": "ap-southeast-2" });
	pulumi.runtime.setMocks(
		{
			newResource: (args) => {
				const name = typeof args.inputs.name === "string" ? args.inputs.name : `${args.name}-generated`;
				const arn =
					args.type === "aws:iam/role:Role"
						? `arn:aws:iam::${ACCOUNT}:role/${name}`
						: `arn:aws:mock:ap-southeast-2:${ACCOUNT}:${args.type}/${name}`;
				const state = { ...args.inputs, name, arn };
				resources.push({ type: args.type, name: args.name, inputs: args.inputs, state });
				return { id: `${args.name}-id`, state };
			},
			call: (args) => {
				if (args.token === "aws:index/getCallerIdentity:getCallerIdentity") return { accountId: ACCOUNT };
				if (args.token === "aws:servicequotas/getServiceQuota:getServiceQuota") return { value: 4 };
				return args.inputs;
			},
		},
		"save-link",
		"staging",
		true,
	);
	return resources;
}

async function settled(resources: RecordedResource[]): Promise<void> {
	let seen = -1;
	for (let turn = 0; turn < 200 && seen !== resources.length; turn++) {
		seen = resources.length;
		for (let tick = 0; tick < 20; tick++) await new Promise((resolve) => setImmediate(resolve));
	}
}

function buildWorker() {
	return createUnreadSavesCheckLambda({
		lambdaPackage: { containerImage: { imageUri: `${ACCOUNT}.dkr.ecr.ap-southeast-2.amazonaws.com/save-link:test` } },
		timeoutSeconds: 150,
		environmentNames: ["DYNAMODB_ARTICLES_TABLE"],
		environment: { DYNAMODB_ARTICLES_TABLE: "hutch-articles-staging-a1b2c3d" },
		tables: {
			userArticlesTableArn: USER_ARTICLES_TABLE_ARN,
			subscriptionProvidersTableArn: SUBSCRIPTION_PROVIDERS_TABLE_ARN,
			articlesTableArn: ARTICLES_TABLE_ARN,
		},
	});
}

const PolicyDocument = z.object({
	Statement: z.array(
		z.object({
			Effect: z.enum(["Allow", "Deny"]),
			Action: z.union([z.string(), z.array(z.string())]),
			Resource: z.union([z.string(), z.array(z.string())]),
		}),
	),
});
type Statement = z.infer<typeof PolicyDocument>["Statement"][number];

function matchesPattern(pattern: string, value: string): boolean {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
	return new RegExp(`^${escaped}$`, "i").test(value);
}

function asList(value: string | string[]): string[] {
	return typeof value === "string" ? [value] : value;
}

function allows(statements: Statement[], request: { action: string; resource: string }): boolean {
	const matching = statements.filter(
		(statement) =>
			asList(statement.Action).some((action) => matchesPattern(action, request.action)) &&
			asList(statement.Resource).some((resource) => matchesPattern(resource, request.resource)),
	);
	return matching.some(({ Effect }) => Effect === "Allow") && !matching.some(({ Effect }) => Effect === "Deny");
}

function executionRoleStatements(resources: RecordedResource[]): Statement[] {
	const lambdaFunction = resources.find(
		(resource) => resource.type === "aws:lambda/function:Function" && resource.name === "check-unread-saves-handler",
	);
	assert(lambdaFunction, "the worker Lambda function must be created");
	const role = resources.find(
		(resource) => resource.type === "aws:iam/role:Role" && resource.state.arn === lambdaFunction.inputs.role,
	);
	assert(role, "the worker Lambda must run as a role this component creates");
	return resources
		.filter((resource) => resource.type === "aws:iam/rolePolicy:RolePolicy" && resource.inputs.role === role.state.name)
		.flatMap((resource) => PolicyDocument.parse(JSON.parse(z.string().parse(resource.inputs.policy))).Statement);
}

async function buildWorkerResources(): Promise<RecordedResource[]> {
	const resources = recordResources();
	buildWorker();
	await settled(resources);
	return resources;
}

describe("createUnreadSavesCheckLambda", () => {
	it("lets the worker query the saved-at index of user articles", async () => {
		const statements = executionRoleStatements(await buildWorkerResources());

		assert.equal(allows(statements, { action: "dynamodb:Query", resource: SAVED_AT_INDEX_ARN }), true);
		for (const action of WRITE_ACTIONS) {
			assert.equal(allows(statements, { action, resource: SAVED_AT_INDEX_ARN }), false, action);
		}
		assert.equal(
			allows(statements, { action: "dynamodb:Query", resource: `${USER_ARTICLES_TABLE_ARN}/index/userId-readAt-index` }),
			false,
		);
		assert.equal(allows(statements, { action: "dynamodb:BatchGetItem", resource: ARTICLES_TABLE_ARN }), true);
	});

	it("keeps every read and write the matcher files an article with", async () => {
		const statements = executionRoleStatements(await buildWorkerResources());

		for (const action of ["GetItem", "UpdateItem", "Query", "BatchGetItem", "ConditionCheckItem"]) {
			assert.equal(allows(statements, { action: `dynamodb:${action}`, resource: USER_ARTICLES_TABLE_ARN }), true, action);
		}
		for (const action of ["GetItem", "UpdateItem", "Query"]) {
			assert.equal(allows(statements, { action: `dynamodb:${action}`, resource: ARTICLES_TABLE_ARN }), true, action);
		}
		assert.equal(allows(statements, { action: "dynamodb:Query", resource: `${ARTICLES_TABLE_ARN}/index/routeId-index` }), true);
		assert.equal(allows(statements, { action: "dynamodb:GetItem", resource: SUBSCRIPTION_PROVIDERS_TABLE_ARN }), true);
		assert.equal(allows(statements, { action: "dynamodb:UpdateItem", resource: SUBSCRIPTION_PROVIDERS_TABLE_ARN }), false);
	});

	it("lets the worker feed its own queue", async () => {
		const resources = await buildWorkerResources();

		assert.deepEqual(
			resources
				.filter(({ type }) => type === "aws:lambda/functionRecursionConfig:FunctionRecursionConfig")
				.map(({ inputs }) => inputs.recursiveLoop),
			["Allow"],
		);
	});
});

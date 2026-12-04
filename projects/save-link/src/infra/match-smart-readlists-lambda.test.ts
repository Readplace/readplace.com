import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DynamoDBAccess, Lambda, type LambdaPolicy } from "@packages/infra-components/infra";
import { SAVE_LINK_LAMBDA_NAMES } from "@packages/infra-components";
import * as pulumi from "@pulumi/pulumi";
import { z } from "zod";
import { createMatchSmartReadlistsLambda } from "./match-smart-readlists-lambda";

type RecordedResource = { type: string; name: string; state: Record<string, unknown> };

const ACCOUNT = "123456789012";
const STAGE_ARTICLES_ARN = `arn:aws:dynamodb:ap-southeast-2:${ACCOUNT}:table/hutch-articles-stage-a1b2c3`;
const USER_ARTICLES_ARN = `arn:aws:dynamodb:ap-southeast-2:${ACCOUNT}:table/hutch-user-articles-stage-d4e5f6`;
const SUBSCRIPTIONS_ARN = `arn:aws:dynamodb:ap-southeast-2:${ACCOUNT}:table/hutch-subscription-providers-stage-0a1b2c`;
const UNRELATED_TABLE_ARN = `arn:aws:dynamodb:ap-southeast-2:${ACCOUNT}:table/hutch-articles-other-stage`;
const MATCHER_FUNCTION = Lambda.handlerFunctionName(SAVE_LINK_LAMBDA_NAMES.matchSmartReadlists);

function recordResources(): RecordedResource[] {
	const resources: RecordedResource[] = [];
	pulumi.runtime.setAllConfig({ "aws:region": "ap-southeast-2" });
	pulumi.runtime.setMocks(
		{
			newResource: (args) => {
				const name = typeof args.inputs.name === "string" ? args.inputs.name : args.name;
				const arn =
					args.type === "aws:iam/role:Role"
						? `arn:aws:iam::${ACCOUNT}:role/${name}`
						: `arn:aws:${args.type}:ap-southeast-2:${ACCOUNT}:${name}`;
				const state = { ...args.inputs, name, arn };
				resources.push({ type: args.type, name: args.name, state });
				return { id: `${args.name}-id`, state };
			},
			call: (args) => {
				if (args.token === "aws:index/getCallerIdentity:getCallerIdentity") return { accountId: ACCOUNT };
				if (args.token === "aws:servicequotas/getServiceQuota:getServiceQuota") return { value: 4 };
				return args.inputs;
			},
		},
		"save-link",
		"stage",
		true,
	);
	return resources;
}

async function functionRegistered(resources: RecordedResource[], functionName: string): Promise<void> {
	for (let turn = 0; turn < 600; turn++) {
		const found = resources.some(
			(resource) => resource.type === "aws:lambda/function:Function" && resource.state.name === functionName,
		);
		const policiesSettled = resources.filter((resource) => resource.type === "aws:iam/rolePolicy:RolePolicy");
		if (found && policiesSettled.every((resource) => typeof resource.state.policy === "string")) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.fail(`${functionName} was never registered`);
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

function boundStatements(resources: RecordedResource[], functionName: string): Statement[] {
	const lambdaFunction = resources.find(
		(resource) => resource.type === "aws:lambda/function:Function" && resource.state.name === functionName,
	);
	assert(lambdaFunction, `no Lambda function named ${functionName}`);
	const role = resources.find(
		(resource) => resource.type === "aws:iam/role:Role" && resource.state.arn === lambdaFunction.state.role,
	);
	assert(role, `no role matches the execution role of ${functionName}`);
	return resources
		.filter((resource) => resource.type === "aws:iam/rolePolicy:RolePolicy" && resource.state.role === role.state.name)
		.flatMap((resource) => PolicyDocument.parse(JSON.parse(z.string().parse(resource.state.policy))).Statement);
}

function matchesPattern(pattern: string, value: string): boolean {
	const source = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
	return new RegExp(`^${source}$`).test(value);
}

function allows(statements: Statement[], request: { action: string; resource: string }): boolean {
	const listed = (value: string | string[]) => (Array.isArray(value) ? value : [value]);
	const matching = statements.filter(
		(statement) =>
			listed(statement.Action).some((action) => matchesPattern(action, request.action)) &&
			listed(statement.Resource).some((resource) => matchesPattern(resource, request.resource)),
	);
	return matching.some((statement) => statement.Effect === "Allow") && matching.every((statement) => statement.Effect !== "Deny");
}

function writeGrantProblems(statements: Statement[]): string[] {
	const problems: string[] = [];
	const check = (expected: boolean, request: { action: string; resource: string }) => {
		if (allows(statements, request) !== expected) {
			problems.push(`${expected ? "denies" : "allows"} ${request.action} on ${request.resource}`);
		}
	};
	check(true, { action: "dynamodb:UpdateItem", resource: STAGE_ARTICLES_ARN });
	check(true, { action: "dynamodb:GetItem", resource: STAGE_ARTICLES_ARN });
	check(true, { action: "dynamodb:Query", resource: `${STAGE_ARTICLES_ARN}/index/url-index` });
	for (const action of ["dynamodb:UpdateItem", "dynamodb:PutItem", "dynamodb:DeleteItem", "dynamodb:BatchWriteItem"]) {
		check(false, { action, resource: `${STAGE_ARTICLES_ARN}/index/url-index` });
		check(false, { action, resource: UNRELATED_TABLE_ARN });
	}
	for (const action of ["dynamodb:PutItem", "dynamodb:DeleteItem", "dynamodb:BatchWriteItem", "dynamodb:Scan"]) {
		check(false, { action, resource: STAGE_ARTICLES_ARN });
	}
	return problems;
}

const environment = {
	DYNAMODB_USER_ARTICLES_TABLE: "hutch-user-articles-stage",
	DYNAMODB_ARTICLES_TABLE: "hutch-articles-stage",
	DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: "hutch-subscription-providers-stage",
	DEEPSEEK_API_KEY: "placeholder",
	EVENT_BUS_NAME: "hutch-events-stage",
	READLIST_FIT_ENGINE: "deepseek-flash",
};

function miswiredLambda(params: { name: string; policies: LambdaPolicy[] }): Lambda {
	const directory = mkdtempSync(join(tmpdir(), "match-smart-readlists-policy-"));
	const assetDir = join(directory, "src");
	mkdirSync(assetDir);
	const entryPoint = join(assetDir, "handler.ts");
	writeFileSync(entryPoint, "export const handler = async () => undefined;\n");
	return new Lambda(params.name, {
		entryPoint,
		outputDir: join(directory, "out"),
		assetDir,
		memorySize: 128,
		timeout: 10,
		environmentNames: [],
		environment: {},
		policies: params.policies,
	});
}

const articlesRead = () =>
	new DynamoDBAccess("articles-read", {
		tables: [{ arn: STAGE_ARTICLES_ARN, includeIndexes: true }],
		actions: ["dynamodb:GetItem", "dynamodb:Query"],
	}).policies;

describe("the Smart Readlist matcher's execution role", () => {
	it("lets the deployed matcher move the shared articles row's savedAt, and grants no other write on articles", async () => {
		const resources = recordResources();

		createMatchSmartReadlistsLambda({
			articlesTableArn: STAGE_ARTICLES_ARN,
			userArticlesTableArn: USER_ARTICLES_ARN,
			subscriptionProvidersTableArn: SUBSCRIPTIONS_ARN,
			environment,
		});
		await functionRegistered(resources, MATCHER_FUNCTION);

		const statements = boundStatements(resources, MATCHER_FUNCTION);
		assert.deepEqual(writeGrantProblems(statements), []);
		assert.equal(allows(statements, { action: "dynamodb:ConditionCheckItem", resource: USER_ARTICLES_ARN }), true);
		assert.equal(allows(statements, { action: "dynamodb:UpdateItem", resource: USER_ARTICLES_ARN }), true);
	}, 60_000);

	it("finds the denial when the write statement is missing", async () => {
		const resources = recordResources();

		miswiredLambda({ name: SAVE_LINK_LAMBDA_NAMES.matchSmartReadlists, policies: articlesRead() });
		await functionRegistered(resources, MATCHER_FUNCTION);

		assert.deepEqual(writeGrantProblems(boundStatements(resources, MATCHER_FUNCTION)), [
			`denies dynamodb:UpdateItem on ${STAGE_ARTICLES_ARN}`,
		]);
	}, 60_000);

	it("finds the denial when the write statement is attached to another Lambda's role", async () => {
		const resources = recordResources();
		const write = new DynamoDBAccess("articles-write", {
			tables: [{ arn: STAGE_ARTICLES_ARN, includeIndexes: false }],
			actions: ["dynamodb:UpdateItem"],
		}).policies;

		miswiredLambda({ name: SAVE_LINK_LAMBDA_NAMES.matchSmartReadlists, policies: articlesRead() });
		miswiredLambda({ name: SAVE_LINK_LAMBDA_NAMES.filterEmailLinks, policies: write });
		await functionRegistered(resources, MATCHER_FUNCTION);
		await functionRegistered(resources, Lambda.handlerFunctionName(SAVE_LINK_LAMBDA_NAMES.filterEmailLinks));

		assert.deepEqual(writeGrantProblems(boundStatements(resources, MATCHER_FUNCTION)), [
			`denies dynamodb:UpdateItem on ${STAGE_ARTICLES_ARN}`,
		]);
	}, 60_000);

	it("finds the denial, and the index write, when the write statement names only the table's indexes", async () => {
		const resources = recordResources();
		const indexOnlyWrite: LambdaPolicy[] = [
			{
				name: "articles-index-write-pol",
				policy: JSON.stringify({
					Version: "2012-10-17",
					Statement: [{ Effect: "Allow", Action: ["dynamodb:UpdateItem"], Resource: [`${STAGE_ARTICLES_ARN}/index/*`] }],
				}),
			},
		];

		miswiredLambda({ name: SAVE_LINK_LAMBDA_NAMES.matchSmartReadlists, policies: [...articlesRead(), ...indexOnlyWrite] });
		await functionRegistered(resources, MATCHER_FUNCTION);

		assert.deepEqual(writeGrantProblems(boundStatements(resources, MATCHER_FUNCTION)), [
			`denies dynamodb:UpdateItem on ${STAGE_ARTICLES_ARN}`,
			`allows dynamodb:UpdateItem on ${STAGE_ARTICLES_ARN}/index/url-index`,
		]);
	}, 60_000);
});

import type * as pulumi from "@pulumi/pulumi";
import { DynamoDBAccess, Lambda } from "@packages/infra-components/infra";
import { SAVE_LINK_LAMBDA_NAMES } from "@packages/infra-components";
import { MATCH_SMART_READLISTS_TIMEOUTS } from "../runtime/domain/match-smart-readlists/timeouts";
import { MATCH_SMART_READLISTS_ENV } from "../runtime/match-smart-readlists.env";

export function createMatchSmartReadlistsLambda(args: {
	articlesTableArn: pulumi.Input<string>;
	userArticlesTableArn: pulumi.Input<string>;
	subscriptionProvidersTableArn: pulumi.Input<string>;
	environment: { [K in (typeof MATCH_SMART_READLISTS_ENV)[number]]: pulumi.Input<string> };
}): Lambda<typeof MATCH_SMART_READLISTS_ENV> {
	const userArticles = new DynamoDBAccess("match-smart-readlists-user-articles-dynamodb", {
		tables: [{ arn: args.userArticlesTableArn, includeIndexes: false }],
		actions: ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:ConditionCheckItem"],
	});

	const subscriptionProviders = new DynamoDBAccess("match-smart-readlists-subscription-providers-dynamodb", {
		tables: [{ arn: args.subscriptionProvidersTableArn, includeIndexes: false }],
		actions: ["dynamodb:GetItem"],
	});

	const articlesRead = new DynamoDBAccess("match-smart-readlists-articles-dynamodb", {
		tables: [{ arn: args.articlesTableArn, includeIndexes: true }],
		actions: ["dynamodb:GetItem", "dynamodb:Query"],
	});

	const articlesSavedAtWrite = new DynamoDBAccess("match-smart-readlists-articles-write-dynamodb", {
		tables: [{ arn: args.articlesTableArn, includeIndexes: false }],
		actions: ["dynamodb:UpdateItem"],
	});

	return new Lambda(SAVE_LINK_LAMBDA_NAMES.matchSmartReadlists, {
		entryPoint: "./src/runtime/match-smart-readlists.main.ts",
		outputDir: ".lib/match-smart-readlists",
		assetDir: "./src",
		memorySize: 256,
		timeout: MATCH_SMART_READLISTS_TIMEOUTS.lambdaSeconds,
		environmentNames: MATCH_SMART_READLISTS_ENV,
		environment: args.environment,
		policies: [
			...userArticles.policies,
			...subscriptionProviders.policies,
			...articlesRead.policies,
			...articlesSavedAtWrite.policies,
		],
	});
}

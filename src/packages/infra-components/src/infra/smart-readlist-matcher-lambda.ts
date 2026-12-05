import type * as pulumi from "@pulumi/pulumi";
import { SAVE_LINK_LAMBDA_NAMES } from "../save-link-lambdas";
import { DynamoDBAccess } from "./dynamodb-access";
import { Lambda, type LambdaPackage } from "./lambda";

export function createSmartReadlistMatcherLambda<const N extends readonly string[]>(args: {
	lambdaPackage: LambdaPackage;
	timeoutSeconds: number;
	environmentNames: N;
	environment: { [K in NoInfer<N>[number]]: pulumi.Input<string> };
	tables: {
		userArticlesTableArn: pulumi.Input<string>;
		subscriptionProvidersTableArn: pulumi.Input<string>;
		articlesTableArn: pulumi.Input<string>;
	};
}): Lambda<N> {
	const { tables } = args;
	const userArticles = new DynamoDBAccess("match-smart-readlists-user-articles-dynamodb", {
		tables: [{ arn: tables.userArticlesTableArn, includeIndexes: false }],
		actions: ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:ConditionCheckItem"],
	});
	const subscriptionProviders = new DynamoDBAccess("match-smart-readlists-subscription-providers-dynamodb", {
		tables: [{ arn: tables.subscriptionProvidersTableArn, includeIndexes: false }],
		actions: ["dynamodb:GetItem"],
	});
	const articlesRead = new DynamoDBAccess("match-smart-readlists-articles-dynamodb", {
		tables: [{ arn: tables.articlesTableArn, includeIndexes: true }],
		actions: ["dynamodb:GetItem", "dynamodb:Query"],
	});
	const articlesSavedAtWrite = new DynamoDBAccess("match-smart-readlists-articles-write-dynamodb", {
		tables: [{ arn: tables.articlesTableArn, includeIndexes: false }],
		actions: ["dynamodb:UpdateItem"],
	});
	return new Lambda(SAVE_LINK_LAMBDA_NAMES.matchSmartReadlists, {
		...args.lambdaPackage,
		memorySize: 256,
		timeout: args.timeoutSeconds,
		environmentNames: args.environmentNames,
		environment: args.environment,
		policies: [
			...userArticles.policies,
			...subscriptionProviders.policies,
			...articlesRead.policies,
			...articlesSavedAtWrite.policies,
		],
	});
}

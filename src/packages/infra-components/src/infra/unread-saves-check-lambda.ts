import * as pulumi from "@pulumi/pulumi";
import { SAVE_LINK_LAMBDA_NAMES } from "../save-link-lambdas";
import { DynamoDBAccess } from "./dynamodb-access";
import { Lambda, type LambdaPackage } from "./lambda";

export function createUnreadSavesCheckLambda<const N extends readonly string[]>(args: {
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
	const userArticles = new DynamoDBAccess("check-unread-saves-user-articles-dynamodb", {
		tables: [{ arn: tables.userArticlesTableArn, includeIndexes: false }],
		actions: ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:ConditionCheckItem"],
	});
	const savedAtIndex = new DynamoDBAccess("check-unread-saves-saved-at-index-dynamodb", {
		tables: [{ arn: pulumi.interpolate`${tables.userArticlesTableArn}/index/userId-savedAt-index`, includeIndexes: false }],
		actions: ["dynamodb:Query"],
	});
	const subscriptionProviders = new DynamoDBAccess("check-unread-saves-subscription-providers-dynamodb", {
		tables: [{ arn: tables.subscriptionProvidersTableArn, includeIndexes: false }],
		actions: ["dynamodb:GetItem"],
	});
	const articlesRead = new DynamoDBAccess("check-unread-saves-articles-dynamodb", {
		tables: [{ arn: tables.articlesTableArn, includeIndexes: true }],
		actions: ["dynamodb:GetItem", "dynamodb:Query"],
	});
	const articlesBaseTable = new DynamoDBAccess("check-unread-saves-articles-base-dynamodb", {
		tables: [{ arn: tables.articlesTableArn, includeIndexes: false }],
		actions: ["dynamodb:BatchGetItem", "dynamodb:UpdateItem"],
	});
	return new Lambda(SAVE_LINK_LAMBDA_NAMES.checkUnreadSaves, {
		...args.lambdaPackage,
		memorySize: 256,
		timeout: args.timeoutSeconds,
		environmentNames: args.environmentNames,
		environment: args.environment,
		policies: [
			...userArticles.policies,
			...savedAtIndex.policies,
			...subscriptionProviders.policies,
			...articlesRead.policies,
			...articlesBaseTable.policies,
		],
		recursiveLoop: "Allow",
	});
}

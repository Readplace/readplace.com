import type { DynamoDBDocumentClient } from "@packages/storage-client";
import {
	initTransitionAndPersist,
	type ArticleStore,
	type DispatchEffect,
	type LogCrawlSettled,
	type TransitionAndPersist,
} from "@packages/domain/article-aggregate";
import { initDynamoDbArticleStore } from "@packages/article-store";
import { initLambdaEffectDispatcher } from "../domain/article-aggregate/lambda-effect-dispatcher";
import type { EventsDepBundle } from "./events";

export type ArticleAggregateDepBundle = {
	store: ArticleStore;
	dispatchEffect: DispatchEffect;
	transitionAndPersist: TransitionAndPersist;
};

export function initArticleAggregateDepBundle(deps: {
	dynamoClient: DynamoDBDocumentClient;
	articlesTable: string;
	events: EventsDepBundle;
	logCrawlSettled: LogCrawlSettled;
	now: () => Date;
}): ArticleAggregateDepBundle {
	const { store } = initDynamoDbArticleStore({
		client: deps.dynamoClient,
		tableName: deps.articlesTable,
	});
	const { dispatchEffect } = initLambdaEffectDispatcher({
		dispatchGenerateSummary: deps.events.dispatchGenerateSummary,
		publishEvent: deps.events.publishEvent,
	});
	const { transitionAndPersist } = initTransitionAndPersist({
		store,
		dispatchEffect,
		logCrawlSettled: deps.logCrawlSettled,
		now: deps.now,
	});
	return { store, dispatchEffect, transitionAndPersist };
}

export const CHECK_UNREAD_SAVES_TIMEOUTS = {
	lambdaSeconds: 150,
	sqsVisibilitySeconds: 210,
	deepseekTryMs: 40_000,
	deepseekMaxRetries: 2,
	deepseekMs: 120_000,
} as const;

export const CHECK_UNREAD_SAVES_MAX_RECEIVE_COUNT = 4;

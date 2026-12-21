import type { UserId } from "@packages/domain/user";
import type {
	DeleteOnboarding,
	GetOnboardingSignals,
	MarkFirstInboxEmailNoticeSent,
	NativeAppPlatform,
	RecordDeleteArticleAcknowledged,
	RecordEmailStepMarkedDone,
	RecordGmailStepDismissed,
	RecordInboxArticleQueued,
	RecordMarkReadAcrossQueuesAcknowledged,
	RecordNativeAppAnyActivity,
	RecordNativeAppSavedArticle,
	RecordSmartReadlistMinimumReached,
	RecordNextReadMinimumReached,
	RecordOnboardingOutstandingVersion,
} from "@packages/provider-contracts/onboarding-signals";

export function initInMemoryOnboardingSignals(deps: { now: () => Date }): {
	recordNativeAppAnyActivity: RecordNativeAppAnyActivity;
	recordNativeAppSavedArticle: RecordNativeAppSavedArticle;
	recordSmartReadlistMinimumReached: RecordSmartReadlistMinimumReached;
	recordNextReadMinimumReached: RecordNextReadMinimumReached;
	recordInboxArticleQueued: RecordInboxArticleQueued;
	recordEmailStepMarkedDone: RecordEmailStepMarkedDone;
	recordGmailStepDismissed: RecordGmailStepDismissed;
	recordOnboardingOutstandingVersion: RecordOnboardingOutstandingVersion;
	recordMarkReadAcrossQueuesAcknowledged: RecordMarkReadAcrossQueuesAcknowledged;
	recordDeleteArticleAcknowledged: RecordDeleteArticleAcknowledged;
	markFirstInboxEmailNoticeSent: MarkFirstInboxEmailNoticeSent;
	getOnboardingSignals: GetOnboardingSignals;
	deleteOnboarding: DeleteOnboarding;
} {
	const activated: Record<NativeAppPlatform, Set<UserId>> = {
		ios: new Set(),
		android: new Set(),
	};
	const saved: Record<NativeAppPlatform, Set<UserId>> = {
		ios: new Set(),
		android: new Set(),
	};
	const smartReadlistMinimumReached = new Map<UserId, Date>();
	const nextReadMinimumReached = new Map<UserId, Date>();
	const firstInboxArticleQueued = new Map<UserId, Date>();
	const emailStepMarkedDone = new Map<UserId, Date>();
	const gmailStepDismissed = new Map<UserId, Date>();
	const onboardingOutstandingVersion = new Map<UserId, string>();
	const markReadAcrossQueuesAcked = new Map<UserId, Date>();
	const deleteArticleAcked = {
		readlist: new Map<UserId, Date>(),
		"all-readlists": new Map<UserId, Date>(),
	};
	const firstInboxEmailNoticeSent = new Map<UserId, string>();

	const recordNativeAppAnyActivity: RecordNativeAppAnyActivity = async ({ userId, platform }) => {
		activated[platform].add(userId);
	};

	const recordNativeAppSavedArticle: RecordNativeAppSavedArticle = async ({ userId, platform }) => {
		activated[platform].add(userId);
		saved[platform].add(userId);
	};

	const recordSmartReadlistMinimumReached: RecordSmartReadlistMinimumReached = async ({
		userId,
	}) => {
		if (smartReadlistMinimumReached.has(userId)) return;
		smartReadlistMinimumReached.set(userId, deps.now());
	};

	const recordNextReadMinimumReached: RecordNextReadMinimumReached = async ({
		userId,
	}) => {
		if (nextReadMinimumReached.has(userId)) return;
		nextReadMinimumReached.set(userId, deps.now());
	};

	const recordInboxArticleQueued: RecordInboxArticleQueued = async ({ userId }) => {
		if (firstInboxArticleQueued.has(userId)) return;
		firstInboxArticleQueued.set(userId, deps.now());
	};

	const recordEmailStepMarkedDone: RecordEmailStepMarkedDone = async ({ userId }) => {
		if (emailStepMarkedDone.has(userId)) return;
		emailStepMarkedDone.set(userId, deps.now());
	};

	const recordGmailStepDismissed: RecordGmailStepDismissed = async ({ userId }) => {
		if (gmailStepDismissed.has(userId)) return;
		gmailStepDismissed.set(userId, deps.now());
	};

	const recordOnboardingOutstandingVersion: RecordOnboardingOutstandingVersion = async ({
		userId,
		version,
	}) => {
		onboardingOutstandingVersion.set(userId, version);
	};

	const recordMarkReadAcrossQueuesAcknowledged: RecordMarkReadAcrossQueuesAcknowledged = async ({
		userId,
	}) => {
		if (markReadAcrossQueuesAcked.has(userId)) return;
		markReadAcrossQueuesAcked.set(userId, deps.now());
	};

	const recordDeleteArticleAcknowledged: RecordDeleteArticleAcknowledged = async ({ userId, scope }) => {
		if (deleteArticleAcked[scope].has(userId)) return;
		deleteArticleAcked[scope].set(userId, deps.now());
	};

	const markFirstInboxEmailNoticeSent: MarkFirstInboxEmailNoticeSent = async ({
		userId,
		sentAt,
	}) => {
		if (firstInboxEmailNoticeSent.has(userId)) return "already-sent";
		firstInboxEmailNoticeSent.set(userId, sentAt);
		return "claimed";
	};

	const getOnboardingSignals: GetOnboardingSignals = async ({ userId }) => ({
		nativeApp: {
			ios: { installed: activated.ios.has(userId), savedArticle: saved.ios.has(userId) },
			android: {
				installed: activated.android.has(userId),
				savedArticle: saved.android.has(userId),
			},
		},
		smartReadlistMinimumReachedAt: smartReadlistMinimumReached.get(userId),
		nextReadMinimumReachedAt: nextReadMinimumReached.get(userId),
		firstInboxArticleQueuedAt: firstInboxArticleQueued.get(userId),
		emailStepMarkedDoneAt: emailStepMarkedDone.get(userId),
		gmailStepDismissedAt: gmailStepDismissed.get(userId),
		onboardingOutstandingVersion: onboardingOutstandingVersion.get(userId),
		markReadAcrossQueuesAckedAt: markReadAcrossQueuesAcked.get(userId),
		deleteArticleAckedAt: deleteArticleAcked.readlist.get(userId),
		deleteArticleAcrossReadlistsAckedAt: deleteArticleAcked["all-readlists"].get(userId),
	});

	const deleteOnboarding: DeleteOnboarding = async ({ userId }) => {
		activated.ios.delete(userId);
		activated.android.delete(userId);
		saved.ios.delete(userId);
		saved.android.delete(userId);
		smartReadlistMinimumReached.delete(userId);
		nextReadMinimumReached.delete(userId);
		firstInboxArticleQueued.delete(userId);
		emailStepMarkedDone.delete(userId);
		gmailStepDismissed.delete(userId);
		onboardingOutstandingVersion.delete(userId);
		markReadAcrossQueuesAcked.delete(userId);
		deleteArticleAcked.readlist.delete(userId);
		deleteArticleAcked["all-readlists"].delete(userId);
		firstInboxEmailNoticeSent.delete(userId);
	};

	return {
		recordNativeAppAnyActivity,
		recordNativeAppSavedArticle,
		recordSmartReadlistMinimumReached,
		recordNextReadMinimumReached,
		recordInboxArticleQueued,
		recordEmailStepMarkedDone,
		recordGmailStepDismissed,
		recordOnboardingOutstandingVersion,
		recordMarkReadAcrossQueuesAcknowledged,
		recordDeleteArticleAcknowledged,
		markFirstInboxEmailNoticeSent,
		getOnboardingSignals,
		deleteOnboarding,
	};
}

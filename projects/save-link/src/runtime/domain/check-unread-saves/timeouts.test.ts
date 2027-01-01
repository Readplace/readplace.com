import { unreadCheckLeaseUntil } from "@packages/domain/readlist";
import { CHECK_UNREAD_SAVES_MAX_RECEIVE_COUNT, CHECK_UNREAD_SAVES_TIMEOUTS } from "./timeouts";

describe("CHECK_UNREAD_SAVES_TIMEOUTS", () => {
	it("deepseek client aborts before the Lambda timeout", () => {
		const lambdaMs = CHECK_UNREAD_SAVES_TIMEOUTS.lambdaSeconds * 1000;
		expect(CHECK_UNREAD_SAVES_TIMEOUTS.deepseekMs).toBeLessThan(lambdaMs);
	});

	it("SQS visibility timeout outlasts the Lambda timeout plus the receive-to-invoke guard", () => {
		expect(CHECK_UNREAD_SAVES_TIMEOUTS.sqsVisibilitySeconds).toBeGreaterThanOrEqual(
			CHECK_UNREAD_SAVES_TIMEOUTS.lambdaSeconds + 60,
		);
	});

	it("retries a failed step before dead-lettering it", () => {
		expect(CHECK_UNREAD_SAVES_MAX_RECEIVE_COUNT).toBeGreaterThan(1);
	});

	it("three tries fit in one call", () => {
		const { deepseekTryMs, deepseekMaxRetries, deepseekMs } = CHECK_UNREAD_SAVES_TIMEOUTS;
		expect(deepseekMaxRetries + 1).toBe(3);
		expect((deepseekMaxRetries + 1) * deepseekTryMs).toBeLessThanOrEqual(deepseekMs);
	});

	it("the lease outlasts every receive", () => {
		const at = new Date("2026-12-01T00:00:00.000Z");
		const leaseMs = unreadCheckLeaseUntil(at).getTime() - at.getTime();
		expect(leaseMs).toBeGreaterThan(
			CHECK_UNREAD_SAVES_MAX_RECEIVE_COUNT * CHECK_UNREAD_SAVES_TIMEOUTS.sqsVisibilitySeconds * 1000,
		);
	});
});

import assert from "node:assert/strict";
import { UserIdSchema } from "@packages/domain/user";
import type { SubscriptionRecord } from "@packages/provider-contracts/subscription-providers";
import { type PlansPageViewModel, toPlansPageOutcome } from "./plans-page.view-model";

const TRIAL_ENDS_AT = "2026-10-05T03:00:00.000Z";

function row(overrides: Partial<SubscriptionRecord> & Pick<SubscriptionRecord, "status">): SubscriptionRecord {
	return {
		userId: UserIdSchema.parse("plans-reader"),
		provider: "stripe",
		createdAt: "2026-09-21T03:00:00.000Z",
		updatedAt: "2026-09-21T03:00:00.000Z",
		...overrides,
	};
}

function rendered(outcome: ReturnType<typeof toPlansPageOutcome>): PlansPageViewModel {
	assert(outcome.kind === "render", "the plans page must render for this row");
	return outcome.viewModel;
}

function termsText(viewModel: PlansPageViewModel): string {
	return viewModel.termsNote;
}

describe("toPlansPageOutcome", () => {
	describe("a trialing reader early in the trial", () => {
		it("says the plan is paid today, at purchase, with twelve days of trial left", () => {
			const viewModel = rendered(
				toPlansPageOutcome({
					branch: "trialing",
					row: row({ status: "trialing", trialEndsAt: TRIAL_ENDS_AT }),
					now: new Date("2026-09-23T03:00:00.000Z"),
				}),
			);

			assert.equal(viewModel.terms, "charge_today");
			assert.equal(viewModel.tier, "trial");
			assert.equal(termsText(viewModel), "You pay today, when you complete the purchase.");
		});
	});

	describe("a trialing reader whose trial has already ended", () => {
		it("says the first charge is today and reports the reader as inactive", () => {
			const viewModel = rendered(
				toPlansPageOutcome({
					branch: "trialing",
					row: row({ status: "trialing", trialEndsAt: TRIAL_ENDS_AT }),
					now: new Date("2026-10-06T00:00:00.000Z"),
				}),
			);

			assert.equal(viewModel.terms, "charge_today");
			assert.equal(viewModel.tier, "free");
			assert.equal(termsText(viewModel), "You pay today, when you complete the purchase.");
		});
	});

	describe("a cancelled reader", () => {
		it("warns that the card on file is charged today when Readplace still holds one", () => {
			const viewModel = rendered(
				toPlansPageOutcome({
					branch: "cancelled",
					row: row({ status: "cancelled", customerId: "cus_on_file" }),
					now: new Date("2026-10-01T09:00:00.000Z"),
				}),
			);

			assert.equal(viewModel.terms, "charge_today");
			assert.equal(viewModel.tier, "free");
			assert.equal(termsText(viewModel), "Choosing a plan charges your card on file today.");
		});

		it("says the first charge is today when there is no card on file, since the plan goes through checkout", () => {
			const viewModel = rendered(
				toPlansPageOutcome({
					branch: "cancelled",
					row: row({ status: "cancelled" }),
					now: new Date("2026-10-01T09:00:00.000Z"),
				}),
			);

			assert.equal(viewModel.terms, "charge_today");
			assert.equal(termsText(viewModel), "You pay today, when you complete the purchase.");
		});

		it("starts the reader on the plan their cancelled subscription carried, as a subscribe naming none would charge", () => {
			const viewModel = rendered(
				toPlansPageOutcome({
					branch: "cancelled",
					row: row({ status: "cancelled", customerId: "cus_on_file", plan: "monthly" }),
					now: new Date("2026-10-01T09:00:00.000Z"),
				}),
			);

			assert.equal(viewModel.checkedPlan, "monthly");
		});
	});

	describe("a reader with nothing to choose", () => {
		it("sends an active or cancel-pending subscriber to the account page", () => {
			const outcome = toPlansPageOutcome({
				branch: "noop",
				row: row({ status: "active" }),
				now: new Date("2026-10-01T09:00:00.000Z"),
			});

			assert.deepEqual(outcome, { kind: "redirect-to-account" });
		});

		it("sends a founding member, who has no subscription row, to the account page", () => {
			const outcome = toPlansPageOutcome({
				branch: "forbidden",
				row: undefined,
				now: new Date("2026-10-01T09:00:00.000Z"),
			});

			assert.deepEqual(outcome, { kind: "redirect-to-account" });
		});
	});
});

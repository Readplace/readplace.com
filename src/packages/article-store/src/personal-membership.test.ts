import { ReaderArticleHashId, personalReadlistOrder } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { handPickedRolloutCheck } from "./hand-picked-rollout";
import { prepareCanonicalRestore } from "./personal-membership";

const userId = UserIdSchema.parse("reader");
const savedAt = "2026-08-01T01:00:00.000Z";
const pickedAt = "2026-09-01T01:00:00.000Z";
const readAt = "2026-10-01T01:00:00.000Z";
const admittedAt = "2026-12-04T01:00:00.000Z";
const url = "example.invalid/story";
const base = { userId, url, savedAt, status: "unread", provenance: { kind: "web" } };
const order = (time: string) => personalReadlistOrder(time, ReaderArticleHashId.fromResourceUniqueId(url));

async function restore(fields: Record<string, unknown>, revision?: string, marker?: Record<string, unknown>) {
	const send = jest.fn().mockResolvedValueOnce({ Item: marker }).mockResolvedValueOnce({
		Item: revision && { revision, audience: userId },
	});
	const client = { send };
	return prepareCanonicalRestore({ client, tableName: "saves", userId, item: { ...base, ...fields }, at: admittedAt });
}

describe("recreating a canonical save", () => {
	it("admits a historical source at restore time and preserves its unread position", async () => {
		const result = await restore({ personalScope: "reader#uncertain#unread" }, "current");
		expect(result.item).toEqual({ ...base, personalPickedAt: admittedAt, personalUnreadOrderAt: savedAt,
			personalScope: "reader#picked#unread", personalOrder: order(savedAt), personalInferenceRevision: "current", personalPreviouslyUncertain: true });
		expect(result.rolloutChecks).toEqual([handPickedRolloutCheck("saves", userId, "current")]);
	});
	it.each([readAt, undefined])("restores a read pick in reading order, even with a legacy missing readAt", async read => {
		const result = await restore({ status: "read", readAt: read, personalInferenceRevision: "current", personalPickedAt: pickedAt,
			personalUnreadOrderAt: savedAt, personalPreviouslyUncertain: true, provenance: { kind: "import" } }, "current");
		expect(result.item).toMatchObject({ personalScope: "reader#picked#read", personalOrder: order(read ?? savedAt), personalUnreadOrderAt: savedAt,
			personalInferenceRevision: "current", personalPreviouslyUncertain: true });
	});
	it("keeps an explicit pick after the rollout retires", async () => {
		const result = await restore({ personalPickedAt: pickedAt, personalDecision: "picked" });
		expect(result.item).toMatchObject({ personalDecision: "picked", personalPickedAt: admittedAt, personalOrder: order(pickedAt) });
		expect(result.rolloutChecks).toEqual([]);
	});
	it("keeps a legacy explicit pick reader-owned when the source also qualifies", async () => {
		const result = await restore({ personalPickedAt: pickedAt }, "current");
		expect(result.item).toMatchObject({ personalPickedAt: admittedAt, personalOrder: order(pickedAt) });
		expect(result.item).not.toHaveProperty("personalInferenceRevision");
		expect(result.rolloutChecks).toEqual([]);
	});
	it("restores an explicit Add recorded after deletion", async () => {
		const result = await restore({}, undefined, { personalDecision: "new-add", personalDecisionPicked: true });
		expect(result.item).toMatchObject({ personalDecision: "new-add", personalPickedAt: admittedAt, personalOrder: order(savedAt) });
		expect(result.markerFence.ExpressionAttributeValues).toEqual({ ":priorChoice": "new-add" });
	});
	it("honors a later removal over both the stored pick and its source", async () => {
		const result = await restore({ personalPickedAt: pickedAt, personalDecision: "picked" }, "current",
			{ personalDecision: "removed", personalDecisionPicked: false });
		expect(result.item).toEqual({ ...base, personalDecision: "removed" });
	});
	it("leaves retired inference off even after another revision starts", async () => {
		const result = await restore({ personalInferenceRevision: "retired", personalPickedAt: pickedAt, personalPreviouslyUncertain: true }, "next");
		expect(result.item).toEqual({ ...base, personalScope: "reader#uncertain#unread", personalOrder: order(savedAt) });
		expect(result.rolloutChecks).toEqual([]);
	});
	it("keeps the uncertain order for an unqualified legacy save", async () => {
		const result = await restore({ provenance: null, personalScope: "reader#uncertain#unread", personalOrder: order(pickedAt) }, "current");
		expect(result.item).toEqual({ ...base, provenance: null, personalScope: "reader#uncertain#unread", personalOrder: order(pickedAt) });
	});
	it("keeps a historical save in the ordinary list while inference is off", async () => {
		expect((await restore({})).item).toEqual(base);
	});
});

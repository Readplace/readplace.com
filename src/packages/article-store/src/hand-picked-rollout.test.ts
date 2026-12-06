import { activeHandPickedRevision, handPickedRolloutKey, handPickedRolloutCheck } from "./hand-picked-rollout";

describe("Hand Picked rollout", () => {
	it.each([
		[undefined, undefined],
		[{ revision: "v1", audience: "pilot" }, undefined],
		[{ revision: "v1", audience: "owner" }, "v1"],
		[{ revision: "v1", audience: "all" }, "v1"],
	])("reads a strongly consistent revision for this owner", async (Item, expected) => {
		const send = jest.fn().mockResolvedValue({ Item });
		const client = { send };
		expect(await activeHandPickedRevision(client, "saves", "owner")).toBe(expected);
		expect(send.mock.calls[0][0].input).toEqual({ TableName: "saves", Key: handPickedRolloutKey, ConsistentRead: true });
	});
	it("fences a pending inference against disabling or replacing its revision", () => {
		expect(handPickedRolloutCheck("saves", "owner", "v1").ConditionCheck).toMatchObject({
			TableName: "saves", Key: handPickedRolloutKey,
			ExpressionAttributeValues: { ":revision": "v1", ":all": "all", ":owner": "owner" },
		});
	});
});

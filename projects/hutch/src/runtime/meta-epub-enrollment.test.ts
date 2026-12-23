import { ConditionalCheckFailedException, type DynamoDBDocumentClient, TransactionCanceledException } from "@packages/storage-client";
import { initMetaEpubEnrollment } from "./meta-epub-enrollment";
import type { MetaConversion } from "./meta-conversions";

const id = "d9d433fa-5b27-452b-8492-ff4db3a2c846";
const now = 1_797_800_000;
const expiresAt = now + 604800;
const key = { pk: `meta-epub#${id}` };
const tableName = "test-rate-limits";

function fixture(failure?: Error, item?: { enrolled: boolean; expiresAt: number }) {
	const sent: unknown[] = [];
	const client: Pick<DynamoDBDocumentClient, "send"> = {
		send: async (command) => {
			sent.push(command);
			if (failure) throw failure;
			return { Item: item && { ...key, ...item } };
		},
	};
	return { enrollment: initMetaEpubEnrollment({ client, tableName, now: () => new Date(now * 1000) }), sent };
}

describe("Meta EPUB enrollment across Lambda invocations", () => {
	it("checks stored enrollment when a browser restores an old cookie", async () => {
		expect(await fixture().enrollment.active(id)).toBeUndefined();
		expect(await fixture(undefined, { enrolled: false, expiresAt }).enrollment.active(id)).toBe(false);
		expect(await fixture(undefined, { enrolled: true, expiresAt: now }).enrollment.active(id)).toBe(false);
		const { enrollment, sent } = fixture(undefined, { enrolled: true, expiresAt });
		expect(await enrollment.active(id)).toBe(true);
		expect(sent).toMatchObject([{ input: { Key: key, ConsistentRead: true } }]);
	});

	it("enrolls a landing only if no previous enrollment or revocation exists", async () => {
		const { enrollment, sent } = fixture();
		expect(await enrollment.enroll({ id, expiresAt })).toBe(true);
		expect(sent).toMatchObject([{ input: {
			TableName: tableName,
			Item: { ...key, expiresAt, enrolled: true, PageView: true },
			ConditionExpression: "attribute_not_exists(pk)",
		} }]);
	});

	it.each([now - 1, now, expiresAt + 1])("refuses an expired or overlong enrollment (%i)", async (deadline) => {
		const { enrollment, sent } = fixture();
		expect(await enrollment.enroll({ id, expiresAt: deadline })).toBe(false);
		expect(sent).toEqual([]);
	});

	it("does not put arbitrary identifiers into the TTL table", async () => {
		const { enrollment, sent } = fixture();
		await expect(enrollment.enroll({ id: "reader@example.org", expiresAt })).rejects.toThrow();
		expect(sent).toEqual([]);
	});

	it.each<MetaConversion["eventName"]>(["PageView", "EpubReady", "EpubDownloaded", "CompleteRegistration"])("claims %s once while enrollment is active, independently of TTL deletion", async (eventName) => {
		const { enrollment, sent } = fixture();
		expect(await enrollment.claim({ id, eventName, now })).toBe(true);
		expect(sent).toMatchObject([{ input: {
			TableName: tableName,
			Key: key,
			UpdateExpression: "SET #event = :yes",
			ConditionExpression: "enrolled = :yes AND expiresAt > :now AND attribute_not_exists(#event)",
			ExpressionAttributeNames: { "#event": eventName },
			ExpressionAttributeValues: { ":yes": true, ":now": now },
		} }]);
	});

	const viewId = "a90b0af1-4c06-4177-912e-908c70664f9b";
	const repeatView = { id, now, viewId, expiresAt, eventName: "PageView" } as const;

	it("claims a new render once in the same transaction that checks the landing and its original expiry", async () => {
		const { enrollment, sent } = fixture();
		expect(await enrollment.claim(repeatView)).toBe(true);
		expect(sent).toMatchObject([{ input: { TransactItems: [
			{ ConditionCheck: {
				TableName: tableName,
				Key: key,
				ConditionExpression: "enrolled = :yes AND #first = :yes AND expiresAt > :now AND expiresAt = :expiry",
				ExpressionAttributeNames: { "#first": "PageView" },
				ExpressionAttributeValues: { ":yes": true, ":now": now, ":expiry": expiresAt },
			} },
			{ Put: {
				TableName: tableName,
				Item: { pk: `meta-epub-view#${id}#${viewId}`, expiresAt },
				ConditionExpression: "attribute_not_exists(pk)",
			} },
		] } }]);
	});

	it.each([
		{ reason: "revoked landing or missing first view", failed: 0, deadline: expiresAt },
		{ reason: "mismatched landing expiry", failed: 0, deadline: expiresAt - 1 },
		{ reason: "replayed render", failed: 1, deadline: expiresAt },
	])("does not claim a view after a failed condition for $reason", async ({ failed, deadline }) => {
		const { enrollment, sent } = fixture(new TransactionCanceledException({
			$metadata: {}, message: "Transaction cancelled",
			CancellationReasons: [0, 1].map((index) => ({ Code: index === failed ? "ConditionalCheckFailed" : "None" })),
		}));
		expect(await enrollment.claim({ ...repeatView, expiresAt: deadline })).toBe(false);
		expect(sent).toMatchObject([{ input: { TransactItems: [
			{ ConditionCheck: { ExpressionAttributeValues: { ":expiry": deadline } } },
			{ Put: { Item: { expiresAt: deadline } } },
		] } }]);
	});

	it("rejects an invalid render identifier before storage", async () => {
		const { enrollment, sent } = fixture();
		await expect(enrollment.claim({ ...repeatView, viewId: "reader@example.org" })).rejects.toThrow();
		expect(sent).toEqual([]);
	});

	it("rejects replayed enrollments and lost event races", async () => {
		const { enrollment } = fixture(new ConditionalCheckFailedException({ $metadata: {}, message: "conditional check failed" }));
		expect(await enrollment.enroll({ id, expiresAt })).toBe(false);
		expect(await enrollment.claim({ id, eventName: "PageView", now })).toBe(false);
	});

	it("records an opt-out even before enrollment and preserves the original expiry on revocation", async () => {
		const { enrollment, sent } = fixture();
		await enrollment.revoke(id);
		expect(sent).toMatchObject([{ input: {
			TableName: tableName,
			Key: key,
			UpdateExpression: "SET enrolled = :no, expiresAt = if_not_exists(expiresAt, :expiry)",
			ExpressionAttributeValues: { ":no": false, ":expiry": expiresAt },
		} }]);
	});

	it("lets the caller distinguish storage failure from a successful revocation or lost race", async () => {
		const { enrollment } = fixture(new Error("storage unavailable"));
		await expect(enrollment.enroll({ id, expiresAt })).rejects.toThrow("storage unavailable");
		await expect(enrollment.claim({ id, eventName: "PageView", now })).rejects.toThrow("storage unavailable");
		await expect(enrollment.claim(repeatView)).rejects.toThrow("storage unavailable");
		await expect(enrollment.revoke(id)).rejects.toThrow("storage unavailable");
	});
});

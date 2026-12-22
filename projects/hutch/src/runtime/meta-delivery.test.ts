import { queueMetaDelivery, withMetaDelivery } from "./meta-delivery";

it("waits for response-finish work before the Lambda can freeze", async () => {
	const seen: string[] = [];
	await queueMetaDelivery(Promise.resolve());
	const result = await withMetaDelivery(async () => {
		queueMetaDelivery(new Promise<void>((done) => setImmediate(() => { seen.push("finished"); done(); })));
		return 42;
	});
	expect(seen).toEqual(["finished"]);
	expect(result).toBe(42);
});

it("finishes already queued deliveries even if the handler subsequently rejects", async () => {
	const seen: string[] = [];
	const error = new Error("handler failed");
	await expect(withMetaDelivery(async () => {
		queueMetaDelivery(new Promise<void>((done) => setImmediate(() => { seen.push("finished"); done(); })));
		throw error;
	})).rejects.toBe(error);
	expect(seen).toEqual(["finished"]);
});

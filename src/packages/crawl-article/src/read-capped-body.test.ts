import { BodyTooLargeError, readBodyWithCap } from "./read-capped-body";

describe("readBodyWithCap", () => {
	it("returns the full body when it stays within the cap", async () => {
		const response = new Response(Buffer.from("hello world"));

		const buffer = await readBodyWithCap(response, 1024);

		expect(buffer.toString("utf-8")).toBe("hello world");
	});

	it("returns an empty buffer for an empty body", async () => {
		const response = new Response(Buffer.alloc(0));

		const buffer = await readBodyWithCap(response, 1024);

		expect(buffer.byteLength).toBe(0);
	});

	it("throws BodyTooLargeError carrying the observed and cap sizes once the running total exceeds the cap", async () => {
		const response = new Response(Buffer.alloc(100));

		const error = await readBodyWithCap(response, 10).catch((thrown) => thrown);

		expect(error).toBeInstanceOf(BodyTooLargeError);
		expect(error).toMatchObject({ bytes: 100, maxBytes: 10 });
	});

	it("reports the running byte total after each chunk, so an interrupted read says how far it got", async () => {
		const reported: number[] = [];
		const chunks = [new Uint8Array(3), new Uint8Array(4)];
		const response = new Response(
			new ReadableStream<Uint8Array>({
				pull(controller) {
					const chunk = chunks.shift();
					if (chunk === undefined) controller.error(new Error("connection reset"));
					else controller.enqueue(chunk);
				},
			}),
		);

		const error = await readBodyWithCap(response, 1024, (bytesReceived) => reported.push(bytesReceived)).catch((thrown) => thrown);

		expect(error).toMatchObject({ message: "connection reset" });
		expect(reported).toEqual([3, 7]);
	});
});

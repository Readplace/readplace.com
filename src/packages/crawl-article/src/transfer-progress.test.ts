import { describeTransfer, startBodyTransfer, transferSummary } from "./transfer-progress";

function interruptedTransfer(headers: Record<string, string>) {
	const clockReadings = [5_000, 85_005];
	const now = () => clockReadings.shift() ?? Number.NaN;
	const body = startBodyTransfer({ response: new Response("", { status: 200, headers }), now });
	body.bytesReceived = 28_688_138;
	return describeTransfer({ body, now });
}

describe("transfer progress", () => {
	it("reports a body interrupted part way through an identity-encoded transfer", () => {
		const transfer = interruptedTransfer({ "content-length": "32903132", "content-encoding": "identity" });

		expect(transfer).toEqual({ phase: "reading-body", httpStatus: 200, bytesReceived: 28_688_138, expectedBytes: 32_903_132, elapsedMs: 80_005 });
		expect(transferSummary(transfer)).toBe(" (HTTP 200 body: 28688138 of 32903132 bytes after 80005ms)");
	});

	it("leaves the expected length out when the origin declares none", () => {
		expect(interruptedTransfer({})).toMatchObject({ phase: "reading-body", expectedBytes: undefined });
	});

	it("leaves the expected length out when the declared length is not a byte count", () => {
		expect(interruptedTransfer({ "content-length": "32903132, 32903132" })).toMatchObject({ phase: "reading-body", expectedBytes: undefined });
	});

	it("reports a transfer that never reached response headers without a body summary", () => {
		const transfer = describeTransfer({ body: undefined, now: () => 0 });

		expect(transfer).toEqual({ phase: "awaiting-headers" });
		expect(transferSummary(transfer)).toBe("");
	});
});

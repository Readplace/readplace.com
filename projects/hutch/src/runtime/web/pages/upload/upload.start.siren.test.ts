import express from "express";
import request from "supertest";
import { MEDIA_KINDS } from "@packages/media-contracts";
import { generateCspNonce } from "@packages/web-shell";
import { UPLOAD_PROTOCOL_SIREN } from "./upload.outcome.siren";

function appStarting(kindNames: readonly string[]) {
	const app = express();
	app.get("/upload", (req, res) => {
		UPLOAD_PROTOCOL_SIREN.start(res, {
			req,
			bannerState: { isAuthenticated: true, emailVerified: true, cspNonce: generateCspNonce() },
			kinds: [...MEDIA_KINDS.values()].filter((kind) => kindNames.includes(kind.name)),
			transcriptAllowanceSeconds: 1250,
		});
	});
	return app;
}

describe("Siren upload entry", () => {
	it("gives the transcript allowance as a number beside its sentence when an offered kind is transcribed", async () => {
		const response = await request(appStarting(["book", "audio"])).get("/upload");

		expect(response.body.properties.transcriptAllowance).toBe(
			"Audio files get a timestamped transcript, up to 20 minutes a day.",
		);
		expect(response.body.properties.transcriptAllowanceSeconds).toBe(1250);
	});

	it("offers readlists on stage-upload as a hidden field with an empty value", async () => {
		const response = await request(appStarting(["book"])).get("/upload");

		const stageUpload = response.body.actions.find((action: { name: string }) => action.name === "stage-upload");
		expect(stageUpload.fields).toEqual([
			{ name: "fileName", type: "text" },
			{ name: "byteLength", type: "number" },
			{ name: "readlists", type: "hidden", value: "" },
		]);
	});

	it("gives neither the allowance sentence nor its number when no offered kind is transcribed", async () => {
		const response = await request(appStarting(["book"])).get("/upload");

		expect(response.body.properties).not.toHaveProperty("transcriptAllowance");
		expect(response.body.properties).not.toHaveProperty("transcriptAllowanceSeconds");
	});
});

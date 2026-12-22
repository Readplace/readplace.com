import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "esbuild";

describe("popup bundle", () => {
	async function bundledInputs(): Promise<string[]> {
		const result = await build({
			stdin: { contents: 'export { initPopup } from "./src/index";', resolveDir: join(__dirname, "..", ".."), loader: "ts" },
			bundle: true,
			format: "esm",
			write: false,
			metafile: true,
			logLevel: "silent",
		});
		return Object.values(result.metafile.outputs).flatMap((output) =>
			Object.entries(output.inputs)
				.filter(([, input]) => input.bytesInOutput > 0)
				.map(([path]) => path),
		);
	}

	it("keeps only the English zod locale", async () => {
		const locales = (await bundledInputs()).filter((path) => /\/zod\/.*\/locales\//.test(path));

		assert.equal(locales.length, 1);
		assert.match(locales[0], /\/en\.js$/);
	});

	it("carries no CommonJS copy of zod", async () => {
		const inputs = await bundledInputs();

		assert.deepEqual(
			inputs.filter((path) => /\/zod\/.*\.cjs$/.test(path)),
			[],
		);
	});

	it("leaves out the background auth code and the domain package", async () => {
		const inputs = await bundledInputs();

		assert.deepEqual(
			inputs.filter((path) => /src\/auth\//.test(path) || /packages\/domain\//.test(path)),
			[],
		);
	});

	it("keeps the zod configuration", async () => {
		const inputs = await bundledInputs();

		assert.equal(inputs.filter((path) => path.endsWith("zod-config.ts")).length, 1);
	});
});

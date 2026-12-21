import assert from "node:assert/strict";
import path from "node:path";
import { createPlaywrightConfig } from "./playwright-config";
import { READY_NONCE_ENV, readyProbePath } from "./ready-probe";

function localConfig() {
	return createPlaywrightConfig({
		testMatch: "**/*.e2e-local.ts",
		outputDir: "./test-results/local",
		reportDir: "./playwright-report",
		galleryDir: "./test-results/screenshot-gallery",
		baseURL: "http://localhost:4001",
		retries: 0,
		headless: true,
		video: "retain-on-failure",
		launchOptions: { slowMo: 250 },
		webServer: {
			command: "pnpm e2e-server",
			stdout: "pipe",
			stderr: "pipe",
		},
	});
}

describe("createPlaywrightConfig", () => {
	it("starts its own server rather than adopting one already on the port", () => {
		const webServer = localConfig().webServer;
		assert(webServer && !Array.isArray(webServer), "a single webServer is configured");

		expect(webServer.command).toBe("pnpm e2e-server");
		expect(webServer.reuseExistingServer).toBe(false);
	});

	it("probes a readiness URL only the server it launched can answer", () => {
		const webServer = localConfig().webServer;
		assert(webServer && !Array.isArray(webServer), "a single webServer is configured");

		const nonce = webServer.env?.[READY_NONCE_ENV];
		assert(typeof nonce === "string", `${READY_NONCE_ENV} is handed to the server it launches`);
		expect(webServer.url).toBe(`http://localhost:4001${readyProbePath(nonce)}`);
	});

	it("gives every run a nonce of its own so a sibling run's server cannot answer", () => {
		const nonces = Array.from({ length: 5 }, () => {
			const webServer = localConfig().webServer;
			assert(webServer && !Array.isArray(webServer), "a single webServer is configured");
			return webServer.env?.[READY_NONCE_ENV];
		});

		expect(new Set(nonces).size).toBe(5);
	});

	it("runs against an already-deployed target when no server is supplied", () => {
		const config = createPlaywrightConfig({
			testMatch: "**/*.e2e-staging.ts",
			outputDir: "./test-results/staging",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: "https://staging.readplace.com",
			retries: 2,
			headless: true,
			video: "off",
			launchOptions: undefined,
			webServer: undefined,
		});

		expect(config.webServer).toBeUndefined();
		expect(config.use?.baseURL).toBe("https://staging.readplace.com");
		expect(config.retries).toBe(2);
	});

	it("holds every suite to the same screenshot comparison tolerances", () => {
		const config = createPlaywrightConfig({
			testMatch: "**/*.e2e-local.ts",
			outputDir: "./test-results/local",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: "http://localhost:4001",
			retries: 0,
			headless: false,
			video: "on",
			launchOptions: undefined,
			webServer: undefined,
		});

		expect(config.testDir).toBe("./src/e2e");
		expect(config.testMatch).toBe("**/*.e2e-local.ts");
		expect(config.expect?.toHaveScreenshot).toEqual({
			maxDiffPixelRatio: 0,
			threshold: 0.2,
			animations: "disabled",
			caret: "hide",
		});
	});

	it("names the project after the engine it runs, so each engine owns its baselines", () => {
		const shared = {
			testMatch: "**/*-visual.e2e-local.ts",
			outputDir: "./test-results/local",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: undefined,
			retries: 0,
			headless: true,
			video: "off",
			launchOptions: undefined,
			webServer: undefined,
		} as const;

		expect(createPlaywrightConfig({ ...shared }).projects?.[0]?.name).toBe("chromium");
		expect(createPlaywrightConfig({ ...shared, browser: "firefox" }).projects?.[0]?.name).toBe(
			"firefox",
		);
		expect(createPlaywrightConfig({ ...shared, browser: "firefox" }).projects?.[0]?.use).toMatchObject(
			{ defaultBrowserType: "firefox" },
		);
	});

	it("runs tablet specs only on the one Android tablet project, so no spec runs twice", () => {
		const shared = {
			testMatch: "**/*.e2e-local.ts",
			outputDir: "./test-results/local",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: undefined,
			retries: 0,
			headless: true,
			video: "off",
			launchOptions: undefined,
			webServer: undefined,
		} as const;
		const desktopOnly = createPlaywrightConfig({ ...shared }).projects;
		expect(desktopOnly?.map((project) => project.name)).toEqual(["chromium"]);
		expect(desktopOnly?.[0]?.testIgnore).toBe("**/*.android-tablet.e2e-local.ts");

		const projects = createPlaywrightConfig({ ...shared, androidTablet: true }).projects;
		expect(projects?.map((project) => project.name)).toEqual(["chromium", "android-tablet-chrome"]);
		expect(projects?.[0]?.testIgnore).toBe("**/*.android-tablet.e2e-local.ts");
		expect(projects?.[1]?.testMatch).toBe("**/*.android-tablet.e2e-local.ts");
		expect(projects?.[1]?.use).toMatchObject({
			defaultBrowserType: "chromium",
			viewport: { width: 601, height: 962 },
			deviceScaleFactor: 1.33125,
			isMobile: true,
			hasTouch: true,
		});
		expect(projects?.[1]?.use?.userAgent).toContain("Android 9; SM-T395");
		expect(projects?.[1]?.use?.userAgent).not.toContain("Mobile");
	});

	it("leaves the host platform out of a baseline's name, so one renderer owns one baseline", () => {
		const shared = {
			testMatch: "**/*-visual.e2e-local.ts",
			outputDir: "./test-results/local",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: undefined,
			retries: 0,
			headless: true,
			video: "off",
			launchOptions: undefined,
			webServer: undefined,
		} as const;

		const template = createPlaywrightConfig({ ...shared }).snapshotPathTemplate;

		assert(typeof template === "string", "a snapshot path template is configured");
		expect(template).not.toContain("platform");
		expect(template).not.toContain("snapshotSuffix");
		expect(template).toContain("{projectName}");
	});

	it("anchors baselines under the test directory, so a spec at its top level cannot resolve to the filesystem root", () => {
		const shared = {
			testMatch: "**/*-visual.e2e-local.ts",
			outputDir: "./test-results/local",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: undefined,
			retries: 0,
			headless: true,
			video: "off",
			launchOptions: undefined,
			webServer: undefined,
		} as const;

		const template = createPlaywrightConfig({ ...shared }).snapshotPathTemplate;

		assert(typeof template === "string", "a snapshot path template is configured");
		expect(template.startsWith("{snapshotDir}/{testFileDir}/")).toBe(true);
	});

	it("falls back to a two-minute test timeout unless the suite asks for its own", () => {
		const shared = {
			testMatch: "**/*.e2e-local.ts",
			outputDir: "./test-results/local",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: "http://localhost:4001",
			retries: 0,
			headless: true,
			video: "off",
			launchOptions: undefined,
			webServer: undefined,
		} as const;

		expect(createPlaywrightConfig({ ...shared }).timeout).toBe(120000);
		expect(createPlaywrightConfig({ ...shared, timeout: 45000 }).timeout).toBe(45000);
	});

	it("leaves the worker count to Playwright unless the suite caps it", () => {
		const shared = {
			testMatch: "**/*-visual.e2e-local.ts",
			outputDir: "./test-results/local",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: undefined,
			retries: 0,
			headless: true,
			video: "off",
			launchOptions: undefined,
			webServer: undefined,
		} as const;

		expect(createPlaywrightConfig({ ...shared }).workers).toBeUndefined();
		expect(createPlaywrightConfig({ ...shared, workers: 2 }).workers).toBe(2);
	});

	it("keeps service workers out of every suite unless a spec opts in, so a worker can never answer a request a test meant for the server", () => {
		expect(localConfig().use?.serviceWorkers).toBe("block");
	});

	it("renders every suite in en-US whatever locale the machine reports, since the assertions are written against en-US copy", () => {
		const config = localConfig();
		expect(config.use?.locale).toBe("en-US");
		expect(config.projects?.[0]?.use?.locale).toBeUndefined();
	});

	it("writes the HTML report and the screenshot gallery to the folders the suite names, never opening a browser", () => {
		const config = createPlaywrightConfig({
			testMatch: "**/*.e2e-local.ts",
			outputDir: "/frames/run-7/playwright/hutch",
			reportDir: "./playwright-report",
			galleryDir: "./test-results/screenshot-gallery",
			baseURL: "http://localhost:4001",
			retries: 0,
			headless: true,
			video: "off",
			launchOptions: undefined,
			webServer: undefined,
		});

		expect(config.reporter).toEqual([
			["html", { outputFolder: "./playwright-report", open: "never" }],
			[
				path.join(__dirname, "screenshot-gallery-reporter.js"),
				{ outputFolder: "./test-results/screenshot-gallery" },
			],
		]);
	});
});

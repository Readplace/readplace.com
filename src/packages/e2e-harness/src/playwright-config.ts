import assert from 'node:assert'
import { randomUUID } from 'node:crypto'
import { defineConfig, devices } from '@playwright/test'
import { READY_NONCE_ENV, readyProbePath } from './ready-probe'

// The project name reaches disk: Playwright stamps it into every snapshot
// baseline filename, so a suite pinned to one engine names its own baselines.
const BROWSER_DEVICES = {
	chromium: devices['Desktop Chrome'],
	firefox: devices['Desktop Firefox'],
} satisfies Record<string, (typeof devices)[string]>

type BrowserName = keyof typeof BROWSER_DEVICES

const ANDROID_TABLET_SPECS = '**/*.android-tablet.e2e-local.ts'

const GALAXY_TAB_ACTIVE2_CHROME = {
	defaultBrowserType: 'chromium',
	viewport: { width: 601, height: 962 },
	deviceScaleFactor: 1.33125,
	isMobile: true,
	hasTouch: true,
	userAgent:
		'Mozilla/5.0 (Linux; Android 9; SM-T395) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
} satisfies (typeof devices)[string]

const SNAPSHOT_PATH_TEMPLATE =
	'{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}-{projectName}{ext}'

interface PlaywrightConfigOptions {
	testMatch: string
	outputDir: string
	reportDir: string
	galleryDir: string
	baseURL: string | undefined
	retries: number
	headless: boolean
	timeout?: number
	workers?: number
	browser?: BrowserName
	androidTablet?: boolean
	video: 'off' | 'on' | 'retain-on-failure' | 'on-first-retry'
	launchOptions: { slowMo?: number } | undefined
	webServer:
		| {
				command: string
				stdout: 'pipe' | 'ignore'
				stderr: 'pipe' | 'ignore'
			}
		| undefined
}

export const createPlaywrightConfig = (options: PlaywrightConfigOptions) => {
	const readyNonce = randomUUID()
	const browser: BrowserName = options.browser ?? 'chromium'
	return defineConfig({
		testDir: './src/e2e',
		testMatch: options.testMatch,
		outputDir: options.outputDir,
		snapshotPathTemplate: SNAPSHOT_PATH_TEMPLATE,
		fullyParallel: true,
		workers: options.workers,
		forbidOnly: true,
		reporter: [
			['html', { outputFolder: options.reportDir, open: 'never' }],
			[require.resolve('./screenshot-gallery-reporter'), { outputFolder: options.galleryDir }],
		],
		retries: options.retries,
		timeout: options.timeout ?? 120000,
		expect: {
			toHaveScreenshot: {
				maxDiffPixelRatio: 0,
				threshold: 0.2,
				animations: 'disabled',
				caret: 'hide',
			},
		},
		use: {
			baseURL: options.baseURL,
			trace: 'on-first-retry',
			headless: options.headless,
			screenshot: 'only-on-failure',
			video: options.video,
			serviceWorkers: 'block',
			locale: 'en-US',
		},
		projects: [
			{
				name: browser,
				testIgnore: ANDROID_TABLET_SPECS,
				use: {
					...BROWSER_DEVICES[browser],
					launchOptions: options.launchOptions,
				},
			},
			...(options.androidTablet
				? [
						{
							name: 'android-tablet-chrome',
							testMatch: ANDROID_TABLET_SPECS,
							use: {
								...GALAXY_TAB_ACTIVE2_CHROME,
								launchOptions: options.launchOptions,
							},
						},
					]
				: []),
		],
		webServer: options.webServer
			? {
					...options.webServer,
					url: readyProbeUrl(options.baseURL, readyNonce),
					env: { [READY_NONCE_ENV]: readyNonce },
					reuseExistingServer: false,
				}
			: undefined,
	})
}

function readyProbeUrl(baseURL: string | undefined, nonce: string): string {
	assert(baseURL, 'a launched webServer needs a baseURL to build its readiness probe from')
	return `${baseURL}${readyProbePath(nonce)}`
}

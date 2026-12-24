import { defineConfig } from "vitest/config";

// Browser tests start a real Chrome, which can take several seconds on a busy CI machine.
const E2E_TIMEOUT_MS = 60_000;
/** Each file has a Chrome or more, which needs a processor of its own besides the test's. */
const E2E_WORKERS = "50%";

export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "unit",
					include: ["{src,electron,scripts}/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "e2e",
					include: ["test/e2e/**/*.test.ts"],
					globalSetup: ["test/fixtures/buildProgram.ts"],
					maxWorkers: E2E_WORKERS,
					testTimeout: E2E_TIMEOUT_MS,
					hookTimeout: E2E_TIMEOUT_MS,
				},
			},
		],
	},
});

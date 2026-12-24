import { defineConfig } from "vitest/config";

// Browser tests start a real Chrome, which can take several seconds on a busy CI machine.
const E2E_TIMEOUT_MS = 60_000;

export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "unit",
					include: ["{src,gui,electron,scripts}/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "e2e",
					include: ["test/e2e/**/*.test.ts"],
					globalSetup: ["test/fixtures/buildProgram.ts"],
					testTimeout: E2E_TIMEOUT_MS,
					hookTimeout: E2E_TIMEOUT_MS,
				},
			},
		],
	},
});

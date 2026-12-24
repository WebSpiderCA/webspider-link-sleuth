import { buildBundles } from "../../scripts/bundles";

/**
 * Build the program before the end-to-end tests, so that they never run an old one.
 * @return A promise that resolves when it is built
 */
export async function setup(): Promise<void> {
	await buildBundles();
}

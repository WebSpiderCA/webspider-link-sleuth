import { buildBundles } from "./bundles";

try {
	const metafiles = await buildBundles();
	const files = metafiles.flatMap(({ outputs }) => Object.entries(outputs));
	for (const [path, { bytes }] of files) console.log(`Built ${path} (${Math.round(bytes / 1024)} KB)`);
} catch (err) {
	// esbuild has printed what is wrong with the source already.
	console.error(`ERROR: The build failed. ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = 1;
}

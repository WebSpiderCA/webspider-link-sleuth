import { formatBytes } from "../src/lib/format";
import { buildBundles } from "./bundles";

try {
	const metafiles = await buildBundles();
	const files = metafiles.flatMap(({ outputs }) => Object.entries(outputs));
	// Not to stdout: "npm run dev" builds first, and what the program prints there may be read by another one.
	for (const [path, { bytes }] of files) console.error(`Built ${path} (${formatBytes(bytes)})`);
} catch (err) {
	// esbuild has printed what is wrong with the source already.
	console.error(`ERROR: The build failed. ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = 1;
}

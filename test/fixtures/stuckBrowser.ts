// Loaded into the program before it starts, with `--import`: its browser then doesn't close when it is asked to. Node
// runs this file as it is, so it has only types that can be left out.
import { chromium } from "playwright-core";

const launch = chromium.launch.bind(chromium);
chromium.launch = async (options) => {
	const browser = await launch(options);
	browser.close = () => new Promise<void>(() => {});
	return browser;
};

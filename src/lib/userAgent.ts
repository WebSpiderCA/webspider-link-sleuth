import { APP_NAME, VERSION } from "./appInfo";

/** What Chrome calls each system in its user agent, whatever the real version and processor are. */
const WINDOWS_PLATFORM = "Windows NT 10.0; Win64; x64";
const MACOS_PLATFORM = "Macintosh; Intel Mac OS X 10_15_7";
const LINUX_PLATFORM = "X11; Linux x86_64";

/** Our name as one word, as user agents need. It contains "webspider", the name we follow in robots.txt. */
const PRODUCT_NAME = APP_NAME.replaceAll(" ", "");

/**
 * Build the user agent: that of desktop Chrome, with our name and version after it so that site owners can recognise
 * this tool.
 * @param browserVersion The browser's version, such as "158.0.8127.108". Chrome shows only the first number
 * @param platform The system, as in `process.platform`
 * @return The user agent
 */
export function buildUserAgent(browserVersion: string, platform: NodeJS.Platform = process.platform): string {
	const [majorVersion] = browserVersion.split(".", 1);
	return (
		`Mozilla/5.0 (${getPlatformName(platform)}) AppleWebKit/537.36 (KHTML, like Gecko) ` +
		`Chrome/${majorVersion}.0.0.0 Safari/537.36 ${PRODUCT_NAME}/${VERSION}`
	);
}

/** Get what Chrome calls a system in its user agent. */
function getPlatformName(platform: NodeJS.Platform): string {
	if (platform === "win32") return WINDOWS_PLATFORM;
	if (platform === "darwin") return MACOS_PLATFORM;
	return LINUX_PLATFORM;
}

/** A file name in two parts. */
type NameParts = {
	stem: string;
	/** The ending without its dot. Never empty. */
	ending: string;
};

/**
 * The endings that suit a content type; the first is the one to add. Chrome opens a file from disk by its ending, so
 * these are the ones it reads as that type.
 */
const TYPE_ENDINGS: ReadonlyMap<string, readonly string[]> = new Map(
	Object.entries({
		// Pages, styles, scripts and data.
		"text/html": "html htm",
		"application/xhtml+xml": "xhtml xht",
		"text/css": "css",
		"text/javascript": "js mjs",
		"application/javascript": "js mjs",
		"application/x-javascript": "js mjs",
		"text/ecmascript": "js mjs",
		"application/ecmascript": "js mjs",
		"application/json": "json map webmanifest",
		"application/manifest+json": "webmanifest json",
		"application/ld+json": "jsonld json",
		"application/xml": "xml xsl svg rss atom",
		"text/xml": "xml xsl svg rss atom",
		"application/rss+xml": "xml rss",
		"application/atom+xml": "xml atom",
		"application/wasm": "wasm",
		"application/pdf": "pdf",
		"text/csv": "csv",
		"text/vtt": "vtt",
		// Images.
		"image/svg+xml": "svg",
		"image/png": "png apng",
		"image/apng": "png apng",
		"image/jpeg": "jpg jpeg jfif",
		"image/jpg": "jpg jpeg jfif",
		"image/gif": "gif",
		"image/webp": "webp",
		"image/avif": "avif",
		"image/bmp": "bmp",
		"image/x-icon": "ico",
		"image/vnd.microsoft.icon": "ico",
		"image/tiff": "tiff tif",
		// Fonts.
		"font/woff": "woff",
		"application/font-woff": "woff",
		"application/x-font-woff": "woff",
		"font/woff2": "woff2",
		"application/font-woff2": "woff2",
		"font/ttf": "ttf",
		"application/x-font-ttf": "ttf",
		"font/otf": "otf",
		"application/x-font-otf": "otf",
		"application/vnd.ms-fontobject": "eot",
		// Video and sound.
		"video/mp4": "mp4 m4v",
		"video/webm": "webm",
		"video/ogg": "ogv ogg",
		"video/quicktime": "mov",
		"video/x-msvideo": "avi",
		"video/x-matroska": "mkv",
		"audio/mpeg": "mp3",
		"audio/mp4": "m4a mp4",
		"audio/aac": "aac",
		"audio/ogg": "ogg oga opus",
		"audio/wav": "wav",
		"audio/x-wav": "wav",
		"audio/flac": "flac",
		"audio/webm": "weba webm",
	}).map(([type, endings]) => [type, endings.split(" ")]),
);

/** Types that are sent for files of many kinds: the address's own ending says more. This one is for when it has none. */
const LOOSE_TYPE_ENDINGS: ReadonlyMap<string, string> = new Map([
	["text/plain", "txt"],
	["application/zip", "zip"],
	["application/x-zip-compressed", "zip"],
	["application/gzip", "gz"],
	["application/x-gzip", "gz"],
	["application/x-tar", "tar"],
	["application/x-7z-compressed", "7z"],
	["application/vnd.rar", "rar"],
]);
/** For a type that says nothing. */
const UNKNOWN_ENDING = "bin";

/** What an ending looks like: at most as long as "webmanifest". The end of "v1.2 (final)" isn't one. */
const ENDING_PATTERN = /^[a-z\d]{1,11}$/;
/**
 * Endings a file only gets when its type says so. A browser runs the first group as a page, though the site sent it as
 * something else. Windows reads the second by itself as soon as its folder is opened, and can then contact a server.
 */
const RISKY_ENDINGS: ReadonlySet<string> = new Set(
	["html htm shtml shtm ehtml xhtml xht xhtm svg xml xsl mht mhtml", "lnk scf url"].flatMap((endings) =>
		endings.split(" "),
	),
);

/**
 * Split a file name into its stem and an ending that suits its content type. When its own doesn't, it stays in the
 * stem: "photo.jpg" sent as WebP gives "photo.jpg" and "webp".
 * @param name The name from the address
 * @param contentType The content type, with or without parameters
 * @return The two parts. The ending keeps its letter case when it is the name's own
 */
export function splitEnding(name: string, contentType: string): NameParts {
	const type = contentType.split(";", 1)[0].trim().toLowerCase();
	const dotIndex = name.lastIndexOf(".");
	const ownEnding = dotIndex > 0 ? name.slice(dotIndex + 1) : "";
	const ending = ownEnding.toLowerCase();

	const typeEndings = TYPE_ENDINGS.get(type);
	const suits = typeEndings ? typeEndings.includes(ending) : ENDING_PATTERN.test(ending) && !RISKY_ENDINGS.has(ending);
	if (suits) return { stem: name.slice(0, dotIndex), ending: ownEnding };
	return { stem: name, ending: typeEndings?.[0] ?? LOOSE_TYPE_ENDINGS.get(type) ?? UNKNOWN_ENDING };
}

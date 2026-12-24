/** A downloaded file that needs a name. */
export type SavedFile = {
	/** The key of its final address, from `getUrlKey`. */
	key: string;
	/** What it is, as in the `Content-Type` header. It decides the name's ending. "" when it isn't known. */
	contentType: string;
};

/** What is needed to rewrite the links of one saved file. */
export type RewriteContext = {
	/** The file's final address. Relative links start from it, unless the page has a `<base>`. */
	url: string;
	/** Where the file is saved: one of the paths in `savedPaths`. */
	localPath: string;
	/** Every saved address with its path, from `assignLocalPaths`, and those that redirect to one. */
	savedPaths: ReadonlyMap<string, string>;
};

/** A file with its links rewritten. */
export type RewriteResult = {
	text: string;
	/** How many links now lead to a saved file. */
	linkCount: number;
};

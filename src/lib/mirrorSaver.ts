import type { PageLoad } from "../types/browser";
import type { Logger } from "../types/logger";
import type { DownloadStore, StoreResult } from "./downloadStore";
import type { FileDownloader } from "./fileDownloader";
import type { MirrorItem, MirrorPlan, SavedContent } from "./mirrorPlan";
import type { PageCapture } from "./pageCapture";
import type { BrowserCopy } from "./pageRequests";

import { decodeText } from "./charset";
import { isHtmlType } from "./contentTypes";
import { getTextKind, MAX_TEXT_BYTES } from "./mirrorTexts";

/** What a page's HTML from Chrome is: already decoded, and written as UTF-8. */
const SHOWN_CONTENT_TYPE = "text/html; charset=utf-8";
const XHTML_TYPE = "application/xhtml+xml";
const SOURCE_NOTE = "The page as the site sent it, because Chrome doesn't show all of it";

type MirrorSaverTools = {
	plan: MirrorPlan;
	store: DownloadStore;
	downloader: FileDownloader;
	logger: Logger;
	/** Gets each saved style sheet, which can use more files. */
	onStyleSheet: (item: MirrorItem, css: string) => void;
};

/** How to save an address with a request of our own. */
type SourceOptions = {
	/** Why Chrome's page can't be taken. Left out for a file. */
	pageProblem?: string;
	/** Whether to leave a page alone, so that it can be opened. */
	isPageWanted?: boolean;
	/** Says whether a page may be saved from where its address leads. */
	isPageTaken?: (finalUrl: string) => boolean;
};

/**
 * MirrorSaver saves one page or file, from Chrome or from the site, and records what came of it.
 */
export class MirrorSaver {
	private tools: MirrorSaverTools;

	/**
	 * Create the saver for one mirror.
	 * @param tools What it works with
	 */
	public constructor(tools: MirrorSaverTools) {
		this.tools = tools;
	}

	/**
	 * Save a page as Chrome shows it.
	 * @param item The address that answered
	 * @param load How it was loaded
	 * @param html The page
	 * @param content What it holds, for its title
	 * @return A promise that resolves to true when it is saved, and to false when it was too large
	 */
	public async saveShown(
		item: MirrorItem,
		load: PageLoad,
		html: string,
		content: PageCapture["content"],
	): Promise<boolean> {
		const bytes = Buffer.from(html);
		const stored = await this.tools.store.save([bytes], bytes.length);
		if (!stored.file) {
			this.settleRefused(item, stored);
			return false;
		}
		// XHTML that Chrome writes out is still XHTML: read as HTML, its scripts could mean something else.
		const contentType = load.contentType === XHTML_TYPE ? XHTML_TYPE : SHOWN_CONTENT_TYPE;
		const { status } = load;
		await this.settleSaved(item, {
			file: stored.file,
			contentType,
			form: "shown",
			status,
			title: content?.title ?? "",
		});
		return true;
	}

	/**
	 * Save Chrome's copy of a file.
	 * @param item The address the page asked for
	 * @param copy The copy
	 * @return A promise that resolves when it is saved, or was too large
	 */
	public async saveCopy(item: MirrorItem, copy: BrowserCopy): Promise<void> {
		const { bytes, contentType, status, finalUrl, redirects } = copy;
		const stored = await this.tools.store.save([bytes], bytes.length);
		if (!stored.file) {
			this.settleRefused(item, stored);
			return;
		}
		const target = this.tools.plan.getTarget(item, finalUrl);
		this.tools.plan.addRedirects(item, redirects, finalUrl);
		await this.settleSaved(target, { file: stored.file, contentType, form: "sent", status, title: "" });
	}

	/**
	 * Save an address as the site sends it, with a request of our own.
	 * @param item The address
	 * @param options What to do about a page
	 * @return A promise that resolves to true when it is recorded, and to false when it is a page that was left alone
	 */
	public async saveSource(item: MirrorItem, options: SourceOptions = {}): Promise<boolean> {
		const { pageProblem, isPageWanted = false, isPageTaken } = options;
		const { plan, store, downloader } = this.tools;
		// Chrome has tried a page more than once already.
		const isRetried = pageProblem === undefined;
		const download = await downloader.download(new URL(item.url), { isPageWanted, isRetried });
		const { answer } = download;
		if (download.type === "page") return false;
		const isPage = isHtmlType(answer.contentType);
		if (isPage && answer.finalUrl !== item.url && isPageTaken && !isPageTaken(answer.finalUrl)) {
			if (download.type === "saved") await store.discard(download.file);
			plan.settle(item, { type: "skipped", reason: "external", detail: `It leads to ${answer.finalUrl}` });
			return true;
		}
		if (download.type === "skipped") {
			const { reason, detail } = download;
			plan.settle(item, { type: "skipped", reason, detail });
			return true;
		}
		if (download.type !== "saved") {
			// Chrome's own words when neither got an answer.
			const error = answer.status === null ? (pageProblem ?? download.error) : download.error;
			this.settleError(item, { type: download.type, error }, answer);
			return true;
		}
		const target = plan.getTarget(item, answer.finalUrl);
		plan.addRedirects(item, answer.redirects, answer.finalUrl);
		await this.settleSaved(target, {
			file: download.file,
			contentType: answer.headers["content-type"] ?? "",
			form: "sent",
			// Never null: there was an answer.
			status: answer.status ?? 0,
			title: "",
			note: isPage && pageProblem !== undefined ? `${SOURCE_NOTE}: ${pageProblem}` : undefined,
		});
		return true;
	}

	/**
	 * Record an address that couldn't be saved.
	 * @param item The address
	 * @param result What is wrong
	 * @param answer The site's last answer
	 */
	public settleError(
		item: MirrorItem,
		{ type, error }: { type: "failed" | "blocked"; error: string },
		{ status, finalUrl }: { status: number | null; finalUrl: string },
	): void {
		this.tools.plan.settle(item, { type, status, error, finalUrl: finalUrl === item.url ? undefined : finalUrl });
		this.tools.logger.debug(`WARN: Not saved: ${item.url} (${error})`);
	}

	/**
	 * Record a file that the store didn't take.
	 * @param item Its address
	 * @param refusal Why
	 */
	private settleRefused(item: MirrorItem, { problem, detail }: Extract<StoreResult, { file: null }>): void {
		const { plan } = this.tools;
		if (problem === "broken") plan.settle(item, { type: "failed", status: null, error: detail });
		else plan.settle(item, { type: "skipped", reason: problem, detail });
	}

	/**
	 * Record a saved file, and hand on a style sheet's text.
	 * @param item The address that answered
	 * @param content The file
	 * @return A promise that resolves when it is recorded
	 */
	private async settleSaved(item: MirrorItem, content: SavedContent): Promise<void> {
		const { plan, store, logger, onStyleSheet } = this.tools;
		const { file, contentType } = content;
		const unneeded = plan.settle(item, { type: "saved", content });
		if (unneeded) await store.discard(unneeded);
		if (unneeded === file) return;
		logger.debug(`Saved ${item.url}`);
		if (getTextKind(item, contentType) !== "css" || file.size > MAX_TEXT_BYTES) return;
		const { text } = decodeText(await store.read(file), { kind: "css", contentType, fallbackCharset: item.charset });
		onStyleSheet(item, text);
	}
}

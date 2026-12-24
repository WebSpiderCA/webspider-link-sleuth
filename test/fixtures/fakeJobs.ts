import type { JobPlan } from "../../src/lib/jobRequest";
import type { JobEnd, JobExtras, RunJob } from "../../src/lib/jobRunner";
import type { MirrorResult } from "../../src/types/app";

import { parseJobRequest } from "../../src/lib/jobRequest";

/** One job's work, which goes on until the test ends it. */
type FakeRun = {
	plan: JobPlan;
	extras: JobExtras;
	/** End it with a result. */
	end: (changes?: Partial<JobEnd>) => void;
	/** End it with nothing to show. */
	fail: (err: unknown) => void;
};

/**
 * FakeJobs stands in for the crawls, so that a test decides when each job ends and how. Like a real one, a cancelled job
 * ends by itself, with a result.
 */
export class FakeJobs {
	private runs: FakeRun[];

	public constructor() {
		this.runs = [];
	}

	/** Get what does the jobs' work. */
	public getRunner(): RunJob {
		return (plan, extras) =>
			new Promise<JobEnd>((resolve, reject) => {
				const end = (changes: Partial<JobEnd> = {}): void => resolve(makeJobEnd(plan, changes));
				extras.signal.addEventListener("abort", () => end({ stopReason: "cancelled" }), { once: true });
				this.runs.push({ plan, extras, end, fail: reject });
			});
	}

	/** Get the jobs that were started, in order. */
	public getRuns(): FakeRun[] {
		return this.runs;
	}
}

/** Make a plan as the API does from a request. */
export function makePlan(request: Record<string, unknown> = {}): JobPlan {
	return parseJobRequest({ mode: "check", startUrls: ["https://site.test/"], ...request }, "/profile");
}

/** Make what a job gives. */
function makeJobEnd(plan: JobPlan, changes: Partial<JobEnd>): JobEnd {
	const isCheck = plan.mode === "check";
	return {
		// The server passes it on as it is.
		result: { mode: plan.mode, isOldCopyKept: false } as MirrorResult,
		stopReason: null,
		stopError: null,
		fileNames: isCheck ? ["report.html", "urls.csv"] : [],
		hasPage: true,
		...changes,
	};
}

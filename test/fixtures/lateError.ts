// Loaded into the program before it starts, with `--import`: it throws an error that nothing handles once the test has made
// the file. Node runs this file as it is, so it has only types that can be left out.
import { existsSync } from "node:fs";

setInterval(() => {
	if (existsSync("throw-now")) throw new Error("Late");
}, 50).unref();

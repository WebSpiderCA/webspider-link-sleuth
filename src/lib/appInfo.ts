import { productName, version } from "../../package.json";

/** The app's name as people see it, from `productName` in package.json. */
export const APP_NAME: string = productName;

/** The app's version, from `version` in package.json: the only place it is written. */
export const VERSION: string = version;

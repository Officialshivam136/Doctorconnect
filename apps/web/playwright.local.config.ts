// Local runs on a machine without Playwright's own browsers: use the installed Chrome instead.
import base from "./playwright.config";
export default { ...base, use: { ...base.use, channel: "chrome" } };

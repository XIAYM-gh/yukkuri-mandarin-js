export const version = "1.0.3";
export const title = "yukkurimandarin";
export const author = "wubzbz";
export const license = "MIT";
export const copyright = "Copyright (c) 2025 wubzbz";

import { textConvert, pinyinConvert } from "./core.js";
import { DatabaseManager } from "./database-mngr.js";
import { NonHanziModes } from "./settings.js";

export { textConvert, pinyinConvert };
export { DatabaseManager };
export { NonHanziModes };

export default {
  textConvert,
  pinyinConvert,
  DatabaseManager,
  NonHanziModes,
};

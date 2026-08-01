export const version = "1.0.3";
export const title = "yukkurimandarin";
export const author = "wubzbz";
export const license = "MIT";
export const copyright = "Copyright (c) 2025 wubzbz";

import { textConvert, pinyinConvert } from "./core.js";
import { DatabaseManager } from "./database-mngr.js";
import { NonHanziModes } from "./settings.js";
import { cleanPunctuation, normalizeGana } from "./non-hanzi-process.js";

export { textConvert, pinyinConvert };
export { DatabaseManager };
export { NonHanziModes };
export { cleanPunctuation, normalizeGana };

export default {
  textConvert,
  pinyinConvert,
  DatabaseManager,
  NonHanziModes,
  cleanPunctuation,
  normalizeGana,
};

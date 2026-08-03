import { load } from "aquestalk.js";

let aq = null;
let currentVoice = null;
const voiceCache = new Map();
let loadChain = Promise.resolve();

const MAX_CACHE_ENTRIES = 8;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const wavCache = new Map();

function cacheKey(text, speed) {
  return `${speed}|${text}`;
}

function cacheGet(key) {
  const entry = wavCache.get(key);
  if (!entry) return null;
  wavCache.delete(key);
  wavCache.set(key, entry);
  return entry.buffer;
}

function cachePut(key, buffer) {
  wavCache.delete(key);
  wavCache.set(key, { buffer, bytes: buffer.byteLength });
  let total = 0;
  for (const [, entry] of wavCache) total += entry.bytes;
  while (wavCache.size > MAX_CACHE_ENTRIES || total > MAX_CACHE_BYTES) {
    const oldestKey = wavCache.keys().next().value;
    if (oldestKey === undefined) break;
    total -= wavCache.get(oldestKey).bytes;
    wavCache.delete(oldestKey);
  }
}

function cacheClear() {
  wavCache.clear();
}

self.onmessage = (e) => {
  const { type, payload, reqId } = e.data;

  if (type === "load") {
    loadChain = loadChain
      .then(async () => {
        const { voice, disableJit } = payload;
        if (voice === currentVoice) {
          self.postMessage({ type: "load", reqId });
          return;
        }
        const cached = voiceCache.get(voice);
        if (cached) {
          if (aq) {
            try { await aq.destroy(); } catch {}
          }
          aq = cached;
          currentVoice = voice;
          cacheClear();
          self.postMessage({ type: "load", reqId });
          return;
        }
        if (aq) {
          try { await aq.destroy(); } catch {}
          aq = null;
        }
        cacheClear();
        aq = await load(voice, { disableJit });
        currentVoice = voice;
        voiceCache.set(voice, aq);
        self.postMessage({ type: "load", reqId });
      })
      .catch((err) => {
        self.postMessage({ type: "error", reqId, error: err.message });
      });
    return;
  }

  if (type === "speak") {
    if (!aq) {
      self.postMessage({ type: "error", reqId, error: "语音引擎未加载" });
      return;
    }
    const key = cacheKey(payload.text, payload.speed);
    const hit = cacheGet(key);
    if (hit) {
      const copy = hit.slice(0);
      self.postMessage({ type: "speak", reqId, wav: copy, cached: true }, { transfer: [copy] });
      return;
    }
    try {
      const wav = aq.run(payload.text, payload.speed);
      cachePut(key, wav.buffer.slice(0));
      self.postMessage({ type: "speak", reqId, wav: wav.buffer, cached: false }, { transfer: [wav.buffer] });
    } catch (err) {
      self.postMessage({ type: "error", reqId, error: err.message });
    }
    return;
  }
};

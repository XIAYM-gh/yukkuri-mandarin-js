import { load } from "aquestalk.js";
import { createAquesTalk2, createAquesTalk10, splitVoiceId } from "./aq-engines.js";
import aqtk2DllUrl from "./voices/aqtk2/AquesTalk2.dll?url";
import aqtk10DllUrl from "./voices/aqtk10/AquesTalk.dll?url";

const aqtk2PhontUrls = {};
for (const [path, url] of Object.entries(
  import.meta.glob("./voices/aqtk2/phont/*.phont", {
    query: "?url",
    import: "default",
    eager: true,
  })
)) {
  aqtk2PhontUrls[path.split("/").pop().replace(/\.phont$/, "")] = url;
}

const assetCache = new Map();

function loadAsset(url) {
  let pending = assetCache.get(url);
  if (!pending) {
    pending = fetch(url).then((response) => {
      if (!response.ok) {
        throw new Error(`资源加载失败（HTTP ${response.status}）：${url}`);
      }
      return response.arrayBuffer();
    });
    assetCache.set(url, pending);
    pending.catch(() => assetCache.delete(url));
  }
  return pending;
}

async function loadVoiceEngine(voice, disableJit) {
  const { engine, name } = splitVoiceId(voice);
  if (engine === "aqtk2") {
    const phontUrl = aqtk2PhontUrls[name];
    if (!phontUrl) throw new Error(`未知的 AquesTalk2 音色：${name}`);
    const [dll, phont] = await Promise.all([
      loadAsset(aqtk2DllUrl),
      loadAsset(phontUrl),
    ]);
    return createAquesTalk2(dll, phont, { disableJit });
  }
  if (engine === "aqtk10") {
    const dll = await loadAsset(aqtk10DllUrl);
    return createAquesTalk10(dll, name, { disableJit });
  }
  return load(voice, { disableJit });
}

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
        aq = await loadVoiceEngine(voice, disableJit);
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

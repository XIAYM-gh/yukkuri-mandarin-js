import { load } from "aquestalk.js";

let aq = null;

self.onmessage = async (e) => {
  const { type, payload } = e.data;

  if (type === "load") {
    if (aq) {
      try { await aq.destroy(); } catch {}
      aq = null;
    }
    try {
      aq = await load(payload.voice);
      self.postMessage({ type: "load" });
    } catch (err) {
      self.postMessage({ type: "error", error: err.message });
    }
    return;
  }

  if (type === "speak") {
    if (!aq) {
      self.postMessage({ type: "error", error: "语音引擎未加载" });
      return;
    }
    try {
      const wav = aq.run(payload.text, payload.speed);
      self.postMessage({ type: "speak", wav: wav.buffer }, { transfer: [wav.buffer] });
    } catch (err) {
      self.postMessage({ type: "error", error: err.message });
    }
    return;
  }
};
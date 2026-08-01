import { load } from "aquestalk.js";

let aq = null;
let loadChain = Promise.resolve();

self.onmessage = (e) => {
  const { type, payload } = e.data;

  if (type === "load") {
    loadChain = loadChain
      .then(async () => {
        if (aq) {
          try { await aq.destroy(); } catch {}
          aq = null;
        }
        aq = await load(payload.voice);
        self.postMessage({ type: "load" });
      })
      .catch((err) => {
        self.postMessage({ type: "error", forType: "load", error: err.message });
      });
    return;
  }

  if (type === "speak") {
    if (!aq) {
      self.postMessage({ type: "error", forType: "speak", error: "语音引擎未加载" });
      return;
    }
    try {
      const wav = aq.run(payload.text, payload.speed);
      self.postMessage({ type: "speak", wav: wav.buffer }, { transfer: [wav.buffer] });
    } catch (err) {
      self.postMessage({ type: "error", forType: "speak", error: err.message });
    }
    return;
  }
};

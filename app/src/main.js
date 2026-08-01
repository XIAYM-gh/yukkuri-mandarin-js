import { textConvert, NonHanziModes, cleanPunctuation, normalizeGana } from "yukkuri-mandarin-js";

const ARPA_KATA = {
  AA:"アー", AE:"ア", AH:"ア", AO:"オー",
  AW:"アウ", AY:"アイ", EH:"エ", ER:"アー",
  EY:"エイ", IH:"イ", IY:"イー", OW:"オウ",
  OY:"オイ", UH:"ウ", UW:"ウー",
  B:"ブ", CH:"チ", D:"ド", DH:"ズ",
  F:"フ", G:"グ", HH:"ハ", JH:"ジ",
  K:"ク", L:"ル", M:"ム", N:"ン",
  NG:"ング", P:"プ", R:"ル", S:"ス",
  SH:"シ", T:"ト", TH:"ス", V:"ヴ",
  W:"ワ", Y:"イ", Z:"ズ", ZH:"ジ",
};

function arpaToKana(arpa) {
  return arpa.split(/\s+/).map(ph => ARPA_KATA[ph.replace(/\d/g, "")] || ph).join("");
}

const EN_SPELL = {
  A:"エー", B:"ビー", C:"シー", D:"ディー", E:"イー",
  F:"エフ", G:"ジー", H:"エイチ", I:"アイ", J:"ジェー",
  K:"ケー", L:"エル", M:"エム", N:"エヌ", O:"オー",
  P:"ピー", Q:"キュー", R:"アール", S:"エス", T:"ティー",
  U:"ユー", V:"ヴィー", W:"ダブリュー", X:"エックス", Y:"ワイ", Z:"ゼット",
};

let dictionary = null;

function englishToKana(text) {
  if (dictionary && text.length > 1) {
    const word = dictionary[text.toLowerCase()];
    if (word) return arpaToKana(word);
  }
  return [...text.toUpperCase()].map(c => EN_SPELL[c] || c).join("");
}

function getNonHanziConfig() {
  return new NonHanziModes({
    enMode: englishToKana,
    pcMode: (fragment) => cleanPunctuation(fragment, false),
    jaMode: normalizeGana,
  });
}

async function initDict() {
  const m = await import("cmu-pronouncing-dictionary");
  dictionary = m.dictionary;
}

const ttsWorker = new Worker(
  new URL("./tts-worker.js", import.meta.url),
  { type: "module" }
);

let voiceReady = false;
let loadVersion = 0;

function ttsRequest(type, payload) {
  return new Promise((resolve, reject) => {
    const handler = (e) => {
      const { type: respType, forType, error, wav } = e.data;
      if (respType === "error" && (!forType || forType === type)) {
        reject(new Error(error));
        ttsWorker.removeEventListener("message", handler);
      } else if (respType === type) {
        resolve(wav ? new Blob([wav], { type: "audio/wav" }) : undefined);
        ttsWorker.removeEventListener("message", handler);
      }
    };
    ttsWorker.addEventListener("message", handler);
    ttsWorker.postMessage({ type, payload });
  });
}

const inputEl = document.getElementById("input-text");
const previewEl = document.getElementById("preview");
const voiceSelect = document.getElementById("voice-select");
const speedInput = document.getElementById("speed");
const speedValue = document.getElementById("speed-value");
const statusEl = document.getElementById("status");
const speakBtn = document.getElementById("speak-btn");
const downloadBtn = document.getElementById("download-btn");
const accentCheckbox = document.getElementById("without-accent");
const longPauseCheckbox = document.getElementById("long-pause");

let convertTimer = null;
let currentAudio = null;
let currentAudioUrl = null;
let lastWavBlob = null;

function setStatus(text, type = "idle") {
  statusEl.textContent = text;
  statusEl.className = `status-badge ${type}`;
}

function setLoading(loading) {
  speakBtn.disabled = loading || !voiceReady || !previewEl.textContent.trim();
  inputEl.disabled = loading;
  voiceSelect.disabled = loading;
  speedInput.disabled = loading;
}

speedInput.addEventListener("input", () => {
  speedValue.textContent = speedInput.value;
  invalidateAudio();
});

function getPreviewText() {
  return previewEl.textContent.trim();
}

function getSpeakText() {
  const text = getPreviewText();
  return longPauseCheckbox.checked ? text.replace(/。/g, "。。") : text;
}

async function loadVoice(voiceName) {
  const ver = ++loadVersion;
  setStatus(`正在加载语音「${voiceName}」...`, "loading");
  setLoading(true);
  try {
    await ttsRequest("load", { voice: voiceName });
    if (ver !== loadVersion) return false;
    voiceReady = true;
    setStatus("准备就绪", "ready");
    speakBtn.disabled = !getPreviewText();
    return true;
  } catch (err) {
    console.error("Voice load error:", err);
    setStatus(`加载失败: ${err.message}`, "error");
    return false;
  } finally {
    setLoading(false);
  }
}

async function synthesize(text, voice, speed) {
  if (!voiceReady) {
    const ok = await loadVoice(voice);
    if (!ok) return null;
  }
  setStatus("正在合成语音...", "loading");
  setLoading(true);
  try {
    const blob = await ttsRequest("speak", { text, speed });
    lastWavBlob = blob;
    downloadBtn.disabled = false;
    setStatus("合成完成", "ready");
    return blob;
  } catch (err) {
    setStatus(`合成失败: ${err.message}`, "error");
    return null;
  } finally {
    setLoading(false);
  }
}

async function speak(text, voice, speed) {
  if (currentAudio) stopPlayback();

  const blob = await synthesize(text, voice, speed);
  if (!blob) return;

  setLoading(true);
  currentAudioUrl = URL.createObjectURL(blob);
  currentAudio = new Audio(currentAudioUrl);

  currentAudio.addEventListener("ended", () => onPlaybackEnd());
  currentAudio.addEventListener("error", () => onPlaybackEnd(true));

  try {
    await currentAudio.play();
    speakBtn.textContent = "停止";
    setStatus("正在播放...", "playing");
  } catch (err) {
    onPlaybackEnd();
    if (err.name === "AbortError") return;
    setStatus(`播放失败: ${err.message}`, "error");
  }
}

function onPlaybackEnd(failed = false) {
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
  currentAudio = null;
  speakBtn.textContent = "播放语音";
  setStatus(failed ? "播放失败" : "生成完毕", failed ? "error" : "ready");
  setLoading(false);
}

function stopPlayback() {
  if (!currentAudio) return;
  currentAudio.pause();
  currentAudio.src = "";
  currentAudio.load();
  onPlaybackEnd();
  setStatus("已停止", "ready");
}

function convert() {
  const input = inputEl.value.trim();
  if (!input) {
    previewEl.textContent = "（请输入中文）";
    speakBtn.disabled = true;
    return;
  }

  const withoutAccent = accentCheckbox.checked;
  try {
    const result = textConvert(input, {
      withoutAccent,
      nonHanziConfig: getNonHanziConfig(),
    });
    previewEl.textContent = result;
    if (result && voiceReady) {
      speakBtn.disabled = false;
    }
  } catch (err) {
    console.error("Convert error:", err);
    previewEl.textContent = `转换出错: ${err.message}`;
  }
  invalidateAudio();
}

function invalidateAudio() {
  lastWavBlob = null;
}

inputEl.addEventListener("input", () => {
  clearTimeout(convertTimer);
  convertTimer = setTimeout(convert, 300);
});

accentCheckbox.addEventListener("change", convert);
longPauseCheckbox.addEventListener("change", convert);

inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.ctrlKey) {
    clearTimeout(convertTimer);
    convert();
  }
});

speakBtn.addEventListener("click", async () => {
  if (currentAudio) {
    stopPlayback();
    return;
  }
  const text = getSpeakText();
  if (!text) return;
  await speak(text, voiceSelect.value, parseInt(speedInput.value, 10));
});

downloadBtn.addEventListener("click", async () => {
  const text = getSpeakText();
  if (!text) return;

  if (!lastWavBlob) {
    const btnText = downloadBtn.textContent;
    downloadBtn.disabled = true;
    downloadBtn.textContent = "合成中...";
    await synthesize(text, voiceSelect.value, parseInt(speedInput.value, 10));
    downloadBtn.disabled = false;
    downloadBtn.textContent = btnText;
  }

  if (!lastWavBlob) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(lastWavBlob);
  a.download = `yukkuri-${Date.now()}.wav`;
  a.click();
  URL.revokeObjectURL(a.href);
});

voiceSelect.addEventListener("change", async () => {
  invalidateAudio();
  await loadVoice(voiceSelect.value);
});

(async function init() {
  const loadingOverlay = document.getElementById("loading-overlay");
  try {
    const defaultVoice = voiceSelect.value;
    await Promise.all([
      loadVoice(defaultVoice),
      initDict().catch((err) => console.error("Dictionary load error:", err)),
    ]);
    convert();
  } finally {
    loadingOverlay.classList.add("hidden");
  }
})();

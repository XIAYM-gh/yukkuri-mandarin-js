import { textConvert, NonHanziModes, cleanPunctuation, normalizeGana, DatabaseManager, isSupported, filterUnsupported } from "yukkuri-mandarin-js";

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
    pcMode: (fragment) => cleanPunctuation(fragment, longPauseCheckbox.checked),
    jaMode: normalizeGana,
  });
}

let pinyinDb = null;
function getPinyinDb() {
  if (!pinyinDb) pinyinDb = new DatabaseManager();
  return pinyinDb;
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
let previewValid = false;
let isBusy = false;
let loadVersion = 0;

let ttsSeq = 0;
function ttsRequest(type, payload) {
  return new Promise((resolve, reject) => {
    const reqId = ++ttsSeq;
    const handler = (e) => {
      if (e.data.reqId !== reqId) return;
      ttsWorker.removeEventListener("message", handler);
      const { type: respType, error, wav } = e.data;
      if (respType === "error") {
        reject(new Error(error));
      } else {
        resolve({
          blob: wav ? new Blob([wav], { type: "audio/wav" }) : undefined,
          cached: !!e.data.cached,
        });
      }
    };
    ttsWorker.addEventListener("message", handler);
    ttsWorker.postMessage({ type, payload, reqId });
  });
}

const inputEl = document.getElementById("input-text");
const previewEl = document.getElementById("preview");
const voiceSelect = document.getElementById("voice-select");
const speedInput = document.getElementById("speed");
const speedValue = document.getElementById("speed-value");
const speedResetBtn = document.getElementById("speed-reset");
const statusEl = document.getElementById("status");
const genTimeEl = document.getElementById("gen-time");
const speakBtn = document.getElementById("speak-btn");
const downloadBtn = document.getElementById("download-btn");
const accentCheckbox = document.getElementById("without-accent");
const longPauseCheckbox = document.getElementById("long-pause");
const disableJitCheckbox = document.getElementById("disable-jit");

function detectIOSorSafari() {
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    /iPad/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Mac/i.test(navigator.userAgent)) ||
    (/Safari/i.test(navigator.userAgent) && !/Chrome/i.test(navigator.userAgent))
  );
}

const savedJit = localStorage.getItem("yukkuri-disable-jit");
if (savedJit !== null) {
  disableJitCheckbox.checked = savedJit === "true";
} else {
  disableJitCheckbox.checked = detectIOSorSafari();
}

let convertTimer = null;
let currentAudio = null;
let currentAudioUrl = null;
let lastWavBlob = null;
let playbackSeq = 0;

const highlightLayer = document.createElement("div");
highlightLayer.className = "highlight-layer";
inputEl.parentNode.insertBefore(highlightLayer, inputEl);

const unsupportedHint = document.createElement("div");
unsupportedHint.className = "unsupported-hint";
unsupportedHint.hidden = true;

const hintText = document.createElement("span");
hintText.textContent = "包含不支持的字符，已自动过滤";

const stripBtn = document.createElement("button");
stripBtn.className = "strip-btn";
stripBtn.textContent = "自动剔除";
stripBtn.addEventListener("click", () => {
  const filtered = filterUnsupported(inputEl.value);
  if (filtered.length !== inputEl.value.length) {
    inputEl.value = filtered;
    updateHighlight(filtered);
    clearTimeout(convertTimer);
    convertTimer = setTimeout(convert, 0);
  }
});

unsupportedHint.appendChild(hintText);
unsupportedHint.appendChild(stripBtn);
inputEl.parentNode.after(unsupportedHint);

function updateHighlight(text) {
  if (!text) {
    highlightLayer.textContent = "";
    unsupportedHint.hidden = true;
    return;
  }
  let hasUnsupported = false;
  const frag = document.createDocumentFragment();
  for (const char of text) {
    const span = document.createElement("span");
    span.textContent = char;
    if (!isSupported(char)) {
      span.className = "unsupported";
      hasUnsupported = true;
    }
    frag.appendChild(span);
  }
  highlightLayer.textContent = "";
  highlightLayer.appendChild(frag);
  unsupportedHint.hidden = !hasUnsupported;
}

const SETTINGS_KEY = "yukkuri-settings";

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
  } catch {
    return {};
  }
}

function saveSettings() {
  try {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ voice: voiceSelect.value, speed: speedInput.value, jitFallback: jitCheckbox.checked })
    );
  } catch {}
}

function setStatus(text, type = "idle") {
  statusEl.textContent = text;
  statusEl.className = `status-badge ${type}`;
}

function formatDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function refreshControls() {
  speakBtn.disabled = !voiceReady || !previewValid;
  downloadBtn.disabled = !previewValid;
}

function setLoading(loading) {
  isBusy = loading;
  speakBtn.disabled = loading || !voiceReady || !previewValid;
  downloadBtn.disabled = loading || !previewValid;
  inputEl.disabled = loading;
  voiceSelect.disabled = loading;
  speedInput.disabled = loading;
  updateSpeedReset();
}

function updateSpeedReset() {
  speedResetBtn.disabled = isBusy || Number(speedInput.value) === 100;
}

speedInput.addEventListener("input", () => {
  speedValue.textContent = speedInput.value;
  invalidateAudio();
  saveSettings();
  updateSpeedReset();
});

speedResetBtn.addEventListener("click", () => {
  speedInput.value = 100;
  speedValue.textContent = "100";
  invalidateAudio();
  saveSettings();
  updateSpeedReset();
});

function getSpeakText() {
  return previewEl.textContent.trim();
}

async function loadVoice(voiceName) {
  const ver = ++loadVersion;
  setStatus(`正在加载语音「${voiceName}」...`, "loading");
  setLoading(true);
  try {
    const disableJit = disableJitCheckbox.checked;
    await ttsRequest("load", { voice: voiceName, disableJit });
    if (ver !== loadVersion) return false;
    voiceReady = true;
    if (disableJit) {
      setStatus("准备就绪 • 兼容模式（JIT已关闭）", "warning");
    } else {
      setStatus("准备就绪", "ready");
    }
    refreshControls();
    return true;
  } catch (err) {
    if (ver !== loadVersion) return false;
    console.error("Voice load error:", err);
    setStatus(`加载失败: ${err.message}`, "error");
    return false;
  } finally {
    if (ver === loadVersion) setLoading(false);
  }
}

async function synthesize(text, voice, speed) {
  if (!voiceReady && !(await loadVoice(voice))) return null;
  setStatus("正在合成语音...", "loading");
  setLoading(true);
  try {
    const start = performance.now();
    const { blob, cached } = await ttsRequest("speak", { text, speed });
    const elapsed = performance.now() - start;
    lastWavBlob = blob;
    downloadBtn.disabled = false;
    genTimeEl.textContent = `生成用时 ${formatDuration(elapsed)}${cached ? "（已缓存）" : ""}`;
    genTimeEl.hidden = false;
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
  const seq = ++playbackSeq;
  if (currentAudio) stopPlayback();

  const blob = await synthesize(text, voice, speed);
  if (!blob || seq !== playbackSeq) return;

  currentAudioUrl = URL.createObjectURL(blob);
  currentAudio = new Audio(currentAudioUrl);

  currentAudio.addEventListener("ended", () => {
    if (seq === playbackSeq) onPlaybackEnd();
  });
  currentAudio.addEventListener("error", () => {
    if (seq === playbackSeq) onPlaybackEnd(true);
  });

  try {
    await currentAudio.play();
    if (seq !== playbackSeq) return;
    setStatus("正在播放...", "playing");
  } catch (err) {
    if (seq !== playbackSeq) return;
    if (err.name === "AbortError") return;
    onPlaybackEnd();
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
  refreshControls();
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
    previewValid = false;
    refreshControls();
    invalidateAudio();
    return;
  }

  const withoutAccent = accentCheckbox.checked;
  try {
    const result = textConvert(input, {
      withoutAccent,
      pinyinDatabase: getPinyinDb(),
      nonHanziConfig: getNonHanziConfig(),
    });
    if (result) {
      previewEl.textContent = result;
      previewValid = true;
    } else {
      previewEl.textContent = "（无可转换内容）";
      previewValid = false;
    }
  } catch (err) {
    console.error("Convert error:", err);
    previewEl.textContent = `转换出错: ${err.message}`;
    previewValid = false;
  }
  refreshControls();
  invalidateAudio();
}

function invalidateAudio() {
  lastWavBlob = null;
}

function flushConvert() {
  if (convertTimer) {
    clearTimeout(convertTimer);
    convertTimer = null;
    convert();
  }
}

inputEl.addEventListener("input", (e) => {
  if (e.isComposing) return;
  const text = e.target.value;
  updateHighlight(text);
  clearTimeout(convertTimer);
  convertTimer = setTimeout(convert, 300);
});

inputEl.addEventListener("compositionend", () => {
  const text = inputEl.value;
  updateHighlight(text);
  clearTimeout(convertTimer);
  convertTimer = setTimeout(convert, 0);
});

disableJitCheckbox.addEventListener("change", () => {
  localStorage.setItem("yukkuri-disable-jit", disableJitCheckbox.checked);
  invalidateAudio();
  saveSettings();
  loadVoice(voiceSelect.value);
});

accentCheckbox.addEventListener("change", convert);
longPauseCheckbox.addEventListener("change", convert);

speakBtn.addEventListener("click", async () => {
  flushConvert();
  if (!previewValid) return;
  const text = getSpeakText();
  if (!text) return;
  await speak(text, voiceSelect.value, parseInt(speedInput.value, 10));
});

downloadBtn.addEventListener("click", async () => {
  flushConvert();
  if (!previewValid) return;
  const text = getSpeakText();
  if (!text) return;

  if (!lastWavBlob) {
    const btnText = downloadBtn.textContent;
    downloadBtn.disabled = true;
    downloadBtn.textContent = "合成中...";
    await synthesize(text, voiceSelect.value, parseInt(speedInput.value, 10));
    downloadBtn.disabled = !previewValid;
    downloadBtn.textContent = btnText;
  }

  if (!lastWavBlob) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(lastWavBlob);
  a.download = `yukkuri-${voiceSelect.value}-${speedInput.value}-${Date.now()}.wav`;
  a.click();
  URL.revokeObjectURL(a.href);
});

voiceSelect.addEventListener("change", async () => {
  invalidateAudio();
  saveSettings();
  await loadVoice(voiceSelect.value);
});

(async function init() {
  const loadingOverlay = document.getElementById("loading-overlay");
  try {
    const saved = loadSettings();
    if (saved.voice && [...voiceSelect.options].some((o) => o.value === saved.voice)) {
      voiceSelect.value = saved.voice;
    }
    if (saved.speed) {
      const v = Number(saved.speed);
      if (Number.isFinite(v)) {
        speedInput.value = Math.min(Math.max(v, speedInput.min), speedInput.max);
        speedValue.textContent = speedInput.value;
      }
    }
    updateSpeedReset();
    const defaultVoice = voiceSelect.value;
    await Promise.all([
      loadVoice(defaultVoice),
      initDict().catch((err) => console.error("Dictionary load error:", err)),
    ]);
    convert();
    updateHighlight(inputEl.value);
  } finally {
    loadingOverlay.classList.add("hidden");
  }
})();

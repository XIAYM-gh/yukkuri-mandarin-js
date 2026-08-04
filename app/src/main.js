import {
  textConvert,
  NonHanziModes,
  cleanPunctuation,
  normalizeGana,
  DatabaseManager,
  isSupported,
  filterUnsupported,
} from "yukkuri-mandarin-js";

const ARPA_KATA = {
  AA: "アー",
  AE: "ア",
  AH: "ア",
  AO: "オー",
  AW: "アウ",
  AY: "アイ",
  EH: "エ",
  ER: "アー",
  EY: "エイ",
  IH: "イ",
  IY: "イー",
  OW: "オウ",
  OY: "オイ",
  UH: "ウ",
  UW: "ウー",
  B: "ブ",
  CH: "チ",
  D: "ド",
  DH: "ズ",
  F: "フ",
  G: "グ",
  HH: "ハ",
  JH: "ジ",
  K: "ク",
  L: "ル",
  M: "ム",
  N: "ン",
  NG: "ング",
  P: "プ",
  R: "ル",
  S: "ス",
  SH: "シ",
  T: "ト",
  TH: "ス",
  V: "ブ",
  W: "ワ",
  Y: "イ",
  Z: "ズ",
  ZH: "ジ",
};

function arpaToKana(arpa) {
  const phones = arpa.split(/\s+/);
  const end = phones.indexOf("#");
  const validPhones = end >= 0 ? phones.slice(0, end) : phones;
  return validPhones
    .map((ph) => ARPA_KATA[ph.replace(/\d/g, "")] || "")
    .join("");
}

const EN_SPELL = {
  A: "エー",
  B: "ビー",
  C: "シー",
  D: "ディー",
  E: "イー",
  F: "エフ",
  G: "ジー",
  H: "エイチ",
  I: "アイ",
  J: "ジェー",
  K: "ケー",
  L: "エル",
  M: "エム",
  N: "エヌ",
  O: "オー",
  P: "ピー",
  Q: "キュー",
  R: "アール",
  S: "エス",
  T: "ティー",
  U: "ユー",
  V: "ブイ",
  W: "ダブリュー",
  X: "エックス",
  Y: "ワイ",
  Z: "ゼット",
};

let dictionary = null;

function englishToKana(text) {
  if (dictionary && text.length > 1) {
    const word = dictionary[text.toLowerCase()];
    if (word) return arpaToKana(word);
  }
  return [...text.toUpperCase()].map((c) => EN_SPELL[c] || c).join("");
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

const ttsWorker = new Worker(new URL("./tts-worker.js", import.meta.url), {
  type: "module",
});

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
const previewScrollbar = document.getElementById("preview-scrollbar");
const previewThumb = document.getElementById("preview-thumb");

function syncPreviewScroll() {
  const canScroll = previewEl.scrollHeight > previewEl.clientHeight;
  previewScrollbar.classList.toggle("visible", canScroll);
  if (!canScroll) return;
  const trackHeight = previewEl.clientHeight;
  const ratio = trackHeight / previewEl.scrollHeight;
  const thumbHeight = Math.max(24, ratio * trackHeight);
  const scrollable = previewEl.scrollHeight - trackHeight;
  const thumbTravel = trackHeight - thumbHeight;
  previewThumb.style.height = `${thumbHeight}px`;
  previewThumb.style.top = `${(previewEl.scrollTop / scrollable) * thumbTravel}px`;
}

previewEl.addEventListener("scroll", syncPreviewScroll);
const voiceSelect = document.getElementById("voice-select");
const speedInput = document.getElementById("speed");
const speedValue = document.getElementById("speed-value");
const speedResetBtn = document.getElementById("speed-reset");
const pitchInput = document.getElementById("pitch");
const pitchValue = document.getElementById("pitch-value");
const pitchResetBtn = document.getElementById("pitch-reset");
const statusEl = document.getElementById("status");
const genTimeEl = document.getElementById("gen-time");
const speakBtn = document.getElementById("speak-btn");
const downloadBtn = document.getElementById("download-btn");
const downloadMp3Btn = document.getElementById("download-btn-mp3");
const accentCheckbox = document.getElementById("without-accent");
const longPauseCheckbox = document.getElementById("long-pause");
const disableJitCheckbox = document.getElementById("disable-jit");

function detectIOSorSafari() {
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Mac/i.test(navigator.userAgent)) ||
    (/Safari/i.test(navigator.userAgent) &&
      !/Chrome/i.test(navigator.userAgent))
  );
}

const savedJit = localStorage.getItem("yukkuri-disable-jit");
if (savedJit !== null) {
  disableJitCheckbox.checked = savedJit === "true";
} else {
  disableJitCheckbox.checked = detectIOSorSafari();
}

let convertTimer = null;
let lastWavBlob = null;
let currentAudio = null;
let currentAudioUrl = null;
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
    syncInputState();
    scheduleConvert(0);
  }
});

function autoGrowInput() {
  inputEl.style.height = "auto";
  inputEl.style.height = `${inputEl.scrollHeight}px`;
}

function syncInputState() {
  autoGrowInput();
  updateHighlight(inputEl.value);
}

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
      JSON.stringify({
        voice: voiceSelect.value,
        speed: speedInput.value,
        pitch: pitchInput.value,
        disableJit: disableJitCheckbox.checked,
      }),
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
  downloadMp3Btn.disabled = !previewValid;
}

function setLoading(loading) {
  isBusy = loading;
  speakBtn.disabled = loading || !voiceReady || !previewValid;
  downloadBtn.disabled = loading || !previewValid;
  downloadMp3Btn.disabled = loading || !previewValid;
  inputEl.disabled = loading;
  voiceSelect.disabled = loading;
  speedInput.disabled = loading;
  pitchInput.disabled = loading;
  speedResetBtn.disabled = loading || Number(speedInput.value) === 100;
  pitchResetBtn.disabled = loading || Number(pitchInput.value) === 0;
}

function syncSliders() {
  speedValue.textContent = speedInput.value;
  speedResetBtn.disabled = Number(speedInput.value) === 100;
  pitchValue.textContent = formatPitch(Number(pitchInput.value));
  pitchResetBtn.disabled = Number(pitchInput.value) === 0;
}

function formatPitch(v) {
  return v > 0 ? `+${v}` : `${v}`;
}

speedInput.addEventListener("input", () => {
  syncSliders();
  invalidateAudio();
  saveSettings();
});

speedResetBtn.addEventListener("click", () => {
  speedInput.value = 100;
  syncSliders();
  invalidateAudio();
  saveSettings();
});

pitchInput.addEventListener("input", syncSliders);

pitchResetBtn.addEventListener("click", () => {
  pitchInput.value = 0;
  syncSliders();
});

function scheduleConvert(delay = 300) {
  clearTimeout(convertTimer);
  convertTimer = setTimeout(convert, delay);
}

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
  stopPlayback();

  const pitch = Number(pitchInput.value);
  const pitchRate = Math.pow(2, pitch / 12);
  const pitchSpeed = Math.round(speed / pitchRate);
  const clampedSpeed = Math.max(50, Math.min(300, pitchSpeed));

  const blob = await synthesize(text, voice, clampedSpeed);
  if (!blob || seq !== playbackSeq) return;

  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  audio.playbackRate = pitchRate;
  audio.preservesPitch = false;
  audio.addEventListener("ended", () => {
    if (seq === playbackSeq) onPlaybackEnd();
  });
  audio.addEventListener("error", () => {
    if (seq !== playbackSeq) return;
    onPlaybackEnd();
    setStatus("播放失败", "error");
  });

  try {
    await audio.play();
  } catch (err) {
    URL.revokeObjectURL(url);
    if (err.name === "AbortError") return;
    if (seq !== playbackSeq) return;
    onPlaybackEnd();
    setStatus(`播放失败: ${err.message}`, "error");
    return;
  }

  if (seq !== playbackSeq) {
    audio.pause();
    audio.src = "";
    URL.revokeObjectURL(url);
    return;
  }

  currentAudio = audio;
  currentAudioUrl = url;
  setStatus("正在播放...", "playing");
}

function onPlaybackEnd() {
  speakBtn.textContent = "播放语音";
  setStatus("生成完毕", "ready");
  refreshControls();
}

function stopPlayback() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.src = "";
    currentAudio.load();
    currentAudio = null;
  }
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
  speakBtn.textContent = "播放语音";
  setStatus("已停止", "ready");
  refreshControls();
}

function convert() {
  const input = inputEl.value.trim();
  if (!input) {
    previewEl.textContent = "N/A";
    previewValid = false;
    syncPreviewScroll();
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
  syncPreviewScroll();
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
  syncInputState();
  scheduleConvert();
});

inputEl.addEventListener("compositionend", () => {
  syncInputState();
  scheduleConvert(0);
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

const pitchWorker = new Worker(new URL("./pitch-worker.js", import.meta.url), {
  type: "module",
});

let _pitchReqId = 0;
function renderPitchedWav(blob, pitchSemitones) {
  return new Promise((resolve, reject) => {
    const id = ++_pitchReqId;
    const handler = (e) => {
      if (e.data.id !== id) return;
      pitchWorker.removeEventListener("message", handler);
      if (e.data.ok) resolve(e.data.blob);
      else reject(new Error(e.data.error));
    };
    pitchWorker.addEventListener("message", handler);
    pitchWorker.postMessage({ blob, pitchSemitones, id });
  });
}

const mp3Worker = new Worker(new URL("./mp3-worker.js", import.meta.url), {
  type: "module",
});

let _mp3ReqId = 0;
function encodeMp3(blob, kbps = 128) {
  return new Promise((resolve, reject) => {
    const id = ++_mp3ReqId;
    const handler = (e) => {
      if (e.data.id !== id) return;
      mp3Worker.removeEventListener("message", handler);
      if (e.data.ok) resolve(e.data.blob);
      else reject(new Error(e.data.error));
    };
    mp3Worker.addEventListener("message", handler);
    mp3Worker.postMessage({ blob, kbps, id });
  });
}

async function getRenderWav() {
  if (!lastWavBlob) return null;
  const pitch = Number(pitchInput.value);
  if (pitch !== 0) return renderPitchedWav(lastWavBlob, pitch);
  return lastWavBlob;
}

function downloadBlob(blob, ext) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `yukkuri-${voiceSelect.value}-${speedInput.value}-${String(Number(pitchInput.value)).replace(".", "_")}-${Date.now()}.${ext}`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function runDownload(btn, format) {
  const btnText = btn.textContent;
  btn.disabled = true;
  try {
    if (!lastWavBlob) {
      btn.textContent = "合成中...";
      const text = getSpeakText();
      await synthesize(text, voiceSelect.value, parseInt(speedInput.value, 10));
      btn.disabled = true;
    }
    const wavBlob = await getRenderWav();
    if (!wavBlob) return;
    let blob = wavBlob;
    if (format === "mp3") {
      btn.textContent = "编码中...";
      blob = await encodeMp3(wavBlob);
    }
    downloadBlob(blob, format);
  } catch (err) {
    console.error(`${format} download error:`, err);
    setStatus("下载失败", "error");
  } finally {
    btn.textContent = btnText;
    btn.disabled = !previewValid;
  }
}

downloadBtn.addEventListener("click", () => {
  flushConvert();
  if (!previewValid) return;
  runDownload(downloadBtn, "wav");
});

downloadMp3Btn.addEventListener("click", () => {
  flushConvert();
  if (!previewValid) return;
  runDownload(downloadMp3Btn, "mp3");
});

voiceSelect.addEventListener("change", async () => {
  invalidateAudio();
  saveSettings();
  await loadVoice(voiceSelect.value);
});

function clampRange(input, v) {
  return Math.min(Math.max(v, Number(input.min)), Number(input.max));
}

(async function init() {
  const loadingOverlay = document.getElementById("loading-overlay");
  try {
    const saved = loadSettings();
    if (
      saved.voice &&
      [...voiceSelect.options].some((o) => o.value === saved.voice)
    ) {
      voiceSelect.value = saved.voice;
    }
    if (saved.speed && Number.isFinite(Number(saved.speed))) {
      speedInput.value = clampRange(speedInput, Number(saved.speed));
    }
    if (saved.pitch && Number.isFinite(Number(saved.pitch))) {
      pitchInput.value = String(clampRange(pitchInput, Number(saved.pitch)));
    }
    syncSliders();
    const defaultVoice = voiceSelect.value;
    await Promise.all([
      loadVoice(defaultVoice),
      initDict().catch((err) => console.error("Dictionary load error:", err)),
    ]);
    convert();
    syncInputState();
  } finally {
    loadingOverlay.classList.add("hidden");
  }
})();

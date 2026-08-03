import { textConvert, NonHanziModes, cleanPunctuation, normalizeGana, DatabaseManager, isSupported, filterUnsupported } from "yukkuri-mandarin-js";
import * as Tone from "tone";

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
const pitchInput = document.getElementById("pitch");
const pitchValue = document.getElementById("pitch-value");
const pitchResetBtn = document.getElementById("pitch-reset");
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
let lastWavBlob = null;
let playbackSeq = 0;
let tonePlayer = null;
let tonePitchShift = null;
let _toneGate = null;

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
      JSON.stringify({
        voice: voiceSelect.value,
        speed: speedInput.value,
        pitch: pitchInput.value,
        disableJit: disableJitCheckbox.checked,
      })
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
  pitchInput.disabled = loading;
  speedResetBtn.disabled = loading || Number(speedInput.value) === 100;
  pitchResetBtn.disabled = loading || Number(pitchInput.value) === 0;
}

speedInput.addEventListener("input", () => {
  speedValue.textContent = speedInput.value;
  invalidateAudio();
  saveSettings();
  speedResetBtn.disabled = Number(speedInput.value) === 100;
});

speedResetBtn.addEventListener("click", () => {
  speedInput.value = 100;
  speedValue.textContent = "100";
  invalidateAudio();
  saveSettings();
  speedResetBtn.disabled = true;
});

pitchInput.addEventListener("input", () => {
  const val = Number(pitchInput.value);
  pitchValue.textContent = val > 0 ? `+${val}` : `${val}`;
  if (tonePitchShift) {
    tonePitchShift.pitch = val;
  }
  pitchResetBtn.disabled = val === 0;
});

pitchResetBtn.addEventListener("click", () => {
  pitchInput.value = 0;
  pitchValue.textContent = "0";
  if (tonePitchShift) {
    tonePitchShift.pitch = 0;
  }
  pitchResetBtn.disabled = true;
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
  stopPlayback();

  const blob = await synthesize(text, voice, speed);
  if (!blob || seq !== playbackSeq) return;

  await Tone.start();
  if (seq !== playbackSeq) return;

  // Reuse or create pitch shift node (persistent across playbacks)
  if (!tonePitchShift) {
    tonePitchShift = new Tone.PitchShift({
      pitch: Number(pitchInput.value),
      windowSize: 0.1,
    }).toDestination();
  } else {
    tonePitchShift.pitch = Number(pitchInput.value);
  }

  // Fresh player per playback
  const url = URL.createObjectURL(blob);
  const player = new Tone.Player().connect(tonePitchShift);
  player.onstop = () => {
    if (seq === playbackSeq) onPlaybackEnd();
  };

  try {
    await player.load(url);
  } catch (err) {
    URL.revokeObjectURL(url);
    if (seq !== playbackSeq) return;
    onPlaybackEnd();
    setStatus(`播放失败: ${err.message}`, "error");
    return;
  }

  if (seq !== playbackSeq) {
    player.dispose();
    URL.revokeObjectURL(url);
    return;
  }

  tonePlayer = player;
  player.start();
  setStatus("正在播放...", "playing");
}

function onPlaybackEnd() {
  if (tonePlayer) {
    tonePlayer.dispose();
    tonePlayer = null;
  }
  speakBtn.textContent = "播放语音";
  setStatus("生成完毕", "ready");
  refreshControls();
}

function stopPlayback() {
  if (tonePlayer) {
    tonePlayer.stop();
    tonePlayer.dispose();
    tonePlayer = null;
  }
  speakBtn.textContent = "播放语音";
  setStatus("已停止", "ready");
  refreshControls();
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

async function renderPitchedWav(blob, pitchSemitones) {
  // Convert blob → AudioBuffer → render through PitchShift → return WAV blob
  const arrayBuffer = await blob.arrayBuffer();
  const url = URL.createObjectURL(blob);

  // Measure source duration
  const measurer = new AudioContext();
  const srcBuffer = await measurer.decodeAudioData(arrayBuffer.slice(0));
  const duration = srcBuffer.duration;
  const sampleRate = srcBuffer.sampleRate;
  const channels = srcBuffer.numberOfChannels;
  measurer.close();

  // Offline render with pitch shift
  const result = await Tone.Offline((ctx) => {
    // Create a Player from the loaded buffer
    const load = Tone.ToneAudioBuffer.fromArray(
      Array.from({ length: channels }, (_, ch) => srcBuffer.getChannelData(ch))
    );
    const player = new Tone.Player(load)
      .connect(new Tone.PitchShift({ pitch: pitchSemitones }).toDestination());
    player.start(0);
  }, duration, channels, sampleRate);

  URL.revokeObjectURL(url);
  return wavFromAudioBuffer(result);
}

function wavFromAudioBuffer(buf) {
  const numChannels = buf.numberOfChannels;
  const sampleRate = buf.sampleRate;
  const length = buf.length;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * bitsPerSample / 8;
  const blockAlign = numChannels * bitsPerSample / 8;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  function writeString(offset, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  }

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, buf.getChannelData(ch)[i]));
      const val = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
      view.setInt16(offset, val, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}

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

  const pitch = Number(pitchInput.value);
  let wavBlob = lastWavBlob;
  if (pitch !== 0) {
    const btnText = downloadBtn.textContent;
    downloadBtn.disabled = true;
    downloadBtn.textContent = "渲染中...";
    try {
      wavBlob = await renderPitchedWav(lastWavBlob, pitch);
    } catch (err) {
      console.error("Pitch render error:", err);
      setStatus("渲染失败", "error");
    }
    downloadBtn.disabled = !previewValid;
    downloadBtn.textContent = btnText;
  }

  const a = document.createElement("a");
  a.href = URL.createObjectURL(wavBlob);
  a.download = `yukkuri-${voiceSelect.value}-${speedInput.value}-${String(pitch).replace(".", "_")}-${Date.now()}.wav`;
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
    if (saved.pitch) {
      const v = Number(saved.pitch);
      if (Number.isFinite(v)) {
        pitchInput.value = String(v);
        pitchValue.textContent = v > 0 ? `+${v}` : `${v}`;
      }
    }
    speedResetBtn.disabled = Number(speedInput.value) === 100;
    pitchResetBtn.disabled = Number(pitchInput.value) === 0;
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

import { parseWav, wavEncode } from "./wav-parse.js";

function resamplePitch(samples, ratio) {
  if (ratio === 1) return new Float32Array(samples);
  const outLen = Math.round(samples.length / ratio);
  const output = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(idx0 + 1, samples.length - 1);
    const frac = srcIdx - idx0;
    output[i] = samples[idx0] + (samples[idx1] - samples[idx0]) * frac;
  }
  return output;
}

self.onmessage = async (e) => {
  const { blob, pitchSemitones, id } = e.data;

  try {
    const arrayBuffer = await blob.arrayBuffer();
    const { channels, sampleRate, numChannels } = parseWav(arrayBuffer);
    const ratio = Math.pow(2, pitchSemitones / 12);

    const outChannels = [];
    for (let ch = 0; ch < numChannels; ch++) {
      outChannels.push(resamplePitch(channels[ch], ratio));
    }

    self.postMessage({ blob: wavEncode(outChannels, sampleRate), id, ok: true });
  } catch (err) {
    self.postMessage({ error: err.message, id, ok: false });
  }
};

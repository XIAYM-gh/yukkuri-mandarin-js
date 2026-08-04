import { Mp3Encoder } from "@breezystack/lamejs";
import { parseWav } from "./wav-parse.js";

function toInt16(floatArr) {
  const out = new Int16Array(floatArr.length);
  for (let i = 0; i < floatArr.length; i++) {
    const s = Math.max(-1, Math.min(1, floatArr[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

self.onmessage = async (e) => {
  const { blob, kbps, id } = e.data;

  try {
    const arrayBuffer = await blob.arrayBuffer();
    const { channels, sampleRate, numChannels } = parseWav(arrayBuffer);

    const encoder = new Mp3Encoder(numChannels, sampleRate, kbps);
    const left = toInt16(channels[0]);
    const right = numChannels > 1 ? toInt16(channels[1]) : null;

    const data = [];
    const blockSize = 1152;
    for (let i = 0; i < left.length; i += blockSize) {
      const chunk = left.subarray(i, i + blockSize);
      const enc = right
        ? encoder.encodeBuffer(chunk, right.subarray(i, i + blockSize))
        : encoder.encodeBuffer(chunk);
      if (enc.length > 0) data.push(new Uint8Array(enc));
    }
    const end = encoder.flush();
    if (end.length > 0) data.push(new Uint8Array(end));

    self.postMessage({
      blob: new Blob(data, { type: "audio/mpeg" }),
      id,
      ok: true,
    });
  } catch (err) {
    self.postMessage({ error: err.message, id, ok: false });
  }
};

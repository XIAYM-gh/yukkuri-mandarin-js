function parseWav(buf) {
  const view = new DataView(buf);
  const numChannels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);

  let dataOffset = 44;
  let dataSize = 0;
  for (let off = 12; off < buf.byteLength - 8;) {
    const chunkId = String.fromCharCode(view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3));
    const chunkSize = view.getUint32(off + 4, true);
    if (chunkId === "data") {
      dataOffset = off + 8;
      dataSize = chunkSize;
      break;
    }
    off += 8 + chunkSize + (chunkSize % 2);
  }

  const totalSamples = dataSize / (bitsPerSample / 8) / numChannels;
  const channels = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(new Float32Array(totalSamples));
  }

  let byteOff = dataOffset;
  const maxVal = 1 << (bitsPerSample - 1);

  if (bitsPerSample <= 8) {
    for (let i = 0; i < totalSamples; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const u = view.getUint8(byteOff++);
        channels[ch][i] = (u - 128) / 128;
      }
    }
  } else if (bitsPerSample <= 16) {
    for (let i = 0; i < totalSamples; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const s = view.getInt16(byteOff, true);
        channels[ch][i] = s / maxVal;
        byteOff += 2;
      }
    }
  } else if (bitsPerSample <= 24) {
    for (let i = 0; i < totalSamples; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        let s = view.getUint8(byteOff) | (view.getUint8(byteOff + 1) << 8) | (view.getUint8(byteOff + 2) << 16);
        if (s & 0x800000) s -= 0x1000000;
        channels[ch][i] = s / maxVal;
        byteOff += 3;
      }
    }
  } else {
    for (let i = 0; i < totalSamples; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        channels[ch][i] = view.getFloat32(byteOff, true);
        byteOff += 4;
      }
    }
  }

  return { channels, sampleRate, numChannels };
}

function wavEncode(channelData, sampleRate) {
  const numChannels = channelData.length;
  const length = channelData[0].length;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * bitsPerSample / 8;
  const blockAlign = numChannels * bitsPerSample / 8;
  const dataSize = length * blockAlign;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);

  function w(off, str) {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  }

  w(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  w(8, "WAVE");
  w(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  w(36, "data");
  view.setUint32(40, dataSize, true);

  let off = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const s = Math.max(-1, Math.min(1, channelData[ch][i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      off += 2;
    }
  }

  return new Blob([buf], { type: "audio/wav" });
}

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

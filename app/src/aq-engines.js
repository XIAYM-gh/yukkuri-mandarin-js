import {
  V86Emu,
  REG_EAX,
  REG_ESP,
  reg_read_uint32,
  reg_write_uint32,
  push,
  get_arg,
  call,
  convert_sjis,
  from_bytes_uint32,
  to_bytes_uint32,
  WASM_URL,
} from "aquestalk.js";

// AQTK_VOICE: bas, spd, vol, pit, acc, lmd, fsc（值取自 AquesTalk.h 的预设声种）
const AQTK10_PRESETS = {
  f1: { bas: 0, spd: 100, vol: 100, pit: 100, acc: 100, lmd: 100, fsc: 100 },
  f2: { bas: 1, spd: 100, vol: 100, pit: 77, acc: 150, lmd: 100, fsc: 100 },
  f3: { bas: 0, spd: 80, vol: 100, pit: 100, acc: 100, lmd: 61, fsc: 148 },
  m1: { bas: 2, spd: 100, vol: 100, pit: 30, acc: 100, lmd: 100, fsc: 100 },
  m2: { bas: 2, spd: 105, vol: 100, pit: 45, acc: 130, lmd: 120, fsc: 100 },
  r1: { bas: 2, spd: 100, vol: 100, pit: 30, acc: 20, lmd: 190, fsc: 100 },
  r2: { bas: 1, spd: 70, vol: 100, pit: 50, acc: 50, lmd: 50, fsc: 180 },
};

export function splitVoiceId(voice) {
  if (voice.startsWith("aq2-")) return { engine: "aqtk2", name: voice.slice(4) };
  if (voice.startsWith("aq10-")) return { engine: "aqtk10", name: voice.slice(5) };
  return { engine: "aqtk1", name: voice };
}

const STACK_TOP = 0x30000000;
const HEAP_ADDR = 0x20000000;
const HEAP_LEN = 0x2000000;

// v86 的 main_loop 不会在 I/O hook 处立即返回，返回地址后面必须留出可安全滑行的 NOP/零区。
const NOP_SLED_BYTES = 0x100000;
const NOP_SLED = new Uint8Array(NOP_SLED_BYTES).fill(0x90);
const ZERO_PAD = new Uint8Array(0x100000);

const FAKE_HEAP_HANDLE = 1;

const HOOK_NAMES = [
  "GetProcessHeap",
  "HeapAlloc",
  "HeapFree",
  "HeapReAlloc",
  "HeapSize",
  "GetLastError",
  "SetLastError",
  "TlsAlloc",
  "TlsGetValue",
  "TlsSetValue",
  "TlsFree",
  "EnterCriticalSection",
  "LeaveCriticalSection",
  "InitializeCriticalSectionAndSpinCount",
  "DeleteCriticalSection",
  "InitializeSListHead",
  "InterlockedFlushSList",
  "EncodePointer",
  "DecodePointer",
  "GetCurrentThreadId",
  "GetCurrentProcessId",
  "IsDebuggerPresent",
];

// 评估版把ナ行/マ行音素（0x1e-0x22 / 0x27-0x2b）替换成 0x20（ヌ）。
const AQTK2_EVAL_PATTERN = [
  0x8b, 0x06, 0x8a, 0x1c, 0x01, 0x80, 0xfb, 0x1e, 0x72, 0x05, 0x80, 0xfb, 0x22, 0x76, 0x10,
  0x0f, 0xb7, 0xc2, 0x80, 0xfb, 0x27, 0x72, 0x16, 0x0f, 0xb7, 0xc2, 0x80, 0xfb, 0x2b, 0x77,
  0x0e, 0x8b, 0x06, 0xc6, 0x04, 0x01, 0x20,
];

// AquesTalk10 的 AquesTalk_SetDevKey 校验结果被写成 word[0x100617b8] == 0x5856。
const AQTK10_DEVKEY_PATTERN = [
  0xb9, 0x56, 0x58, 0x00, 0x00, 0x33, 0xc0, 0x66, 0x39, 0x0d, 0xb8, 0x17, 0x06, 0x10, 0x0f,
  0x95, 0xc0, 0xc3,
];

function findPattern(bytes, pattern) {
  outer: for (let i = 0; i <= bytes.length - pattern.length; i++) {
    for (let j = 0; j < pattern.length; j++) {
      if (bytes[i + j] !== pattern[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function disableAquesTalk2Eval(bytes) {
  const pos = findPattern(bytes, AQTK2_EVAL_PATTERN);
  if (pos < 0) {
    console.warn("AquesTalk2 评估版限制未找到（可能已是正式版 DLL）");
    return;
  }
  // 把替换音素的 mov byte [ecx+eax], 0x20 改成 NOP。
  bytes.fill(0x90, pos + 33, pos + 37);
}

function disableAquesTalk10Eval(bytes) {
  const pos = findPattern(bytes, AQTK10_DEVKEY_PATTERN);
  if (pos < 0) {
    console.warn("AquesTalk10 开发密钥校验未找到（可能已是正式版 DLL）");
    return;
  }
  // 让 IsDevKeyValid 恒返回 0（视为已设定开发密钥）。
  bytes.set([0x31, 0xc0, 0xc3], pos);
}

function parsePE(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (view.getUint16(0, true) !== 0x5a4d) throw new Error("不是有效的 PE 文件");
  const peOffset = view.getUint32(0x3c, true);
  if (view.getUint32(peOffset, true) !== 0x00004550) throw new Error("不是有效的 PE 文件");
  const machine = view.getUint16(peOffset + 4, true);
  if (machine !== 0x014c) throw new Error(`不支持的 PE 架构: 0x${machine.toString(16)}`);

  const numberOfSections = view.getUint16(peOffset + 6, true);
  const sizeOfOptionalHeader = view.getUint16(peOffset + 20, true);
  const optionalHeaderOffset = peOffset + 24;
  const imageBase = view.getUint32(optionalHeaderOffset + 28, true);
  const sizeOfHeaders = view.getUint32(optionalHeaderOffset + 60, true);
  const sizeOfImage = view.getUint32(optionalHeaderOffset + 56, true);
  const dataDirectoryOffset = optionalHeaderOffset + 96;
  const exportDirRVA = view.getUint32(dataDirectoryOffset, true);
  const importDirRVA = view.getUint32(dataDirectoryOffset + 8, true);

  const sections = [];
  const sectionHeadersOffset = optionalHeaderOffset + sizeOfOptionalHeader;
  for (let i = 0; i < numberOfSections; i++) {
    const offset = sectionHeadersOffset + i * 40;
    sections.push({
      name: new TextDecoder().decode(bytes.slice(offset, offset + 8)).replace(/\0/g, "").trim(),
      virtualAddress: view.getUint32(offset + 12, true),
      virtualSize: view.getUint32(offset + 8, true),
      pointerToRawData: view.getUint32(offset + 20, true),
      sizeOfRawData: view.getUint32(offset + 16, true),
    });
  }

  function rvaToOffset(rva) {
    for (const s of sections) {
      if (rva >= s.virtualAddress && rva < s.virtualAddress + Math.max(s.virtualSize, s.sizeOfRawData)) {
        return s.pointerToRawData + (rva - s.virtualAddress);
      }
    }
    return rva;
  }

  const exports = {};
  if (exportDirRVA !== 0) {
    const exportOffset = rvaToOffset(exportDirRVA);
    const numNames = view.getUint32(exportOffset + 24, true);
    const functionsOffset = rvaToOffset(view.getUint32(exportOffset + 28, true));
    const namesOffset = rvaToOffset(view.getUint32(exportOffset + 32, true));
    const ordinalsOffset = rvaToOffset(view.getUint32(exportOffset + 36, true));
    for (let i = 0; i < numNames; i++) {
      const nameOffset = rvaToOffset(view.getUint32(namesOffset + i * 4, true));
      let name = "";
      for (let j = nameOffset; bytes[j] !== 0; j++) name += String.fromCharCode(bytes[j]);
      const ordinal = view.getUint16(ordinalsOffset + i * 2, true);
      exports[name] = view.getUint32(functionsOffset + ordinal * 4, true);
    }
  }

  const imports = [];
  if (importDirRVA !== 0) {
    let importOffset = rvaToOffset(importDirRVA);
    while (true) {
      const nameRVA = view.getUint32(importOffset + 12, true);
      if (nameRVA === 0) break;
      const firstThunkRVA = view.getUint32(importOffset + 16, true);
      const originalFirstThunkRVA = view.getUint32(importOffset, true) || firstThunkRVA;
      if (firstThunkRVA === 0) break;
      const thunkOffset = rvaToOffset(originalFirstThunkRVA);
      const iatOffset = rvaToOffset(firstThunkRVA);
      for (let idx = 0; idx < 1000; idx++) {
        const thunkValue = view.getUint32(thunkOffset + idx * 4, true);
        if (thunkValue === 0) break;
        if ((thunkValue & 0x80000000) === 0) {
          const nameDataOffset = rvaToOffset(thunkValue);
          let name = "";
          for (let j = nameDataOffset + 2; bytes[j] !== 0; j++) name += String.fromCharCode(bytes[j]);
          imports.push({
            name,
            iatRva: firstThunkRVA + idx * 4,
            target: view.getUint32(iatOffset + idx * 4, true),
          });
        }
      }
      importOffset += 20;
    }
  }

  return { imageBase, sizeOfHeaders, sizeOfImage, sections, exports, imports };
}

function findHeapHandleGlobal(bytes, pe) {
  const getProcessHeap = pe.imports.find((imp) => imp.name === "GetProcessHeap");
  if (!getProcessHeap) return 0;
  const iatAddress = pe.imageBase + getProcessHeap.iatRva;
  const callSite = [
    0xff, 0x15,
    iatAddress & 0xff, (iatAddress >>> 8) & 0xff, (iatAddress >>> 16) & 0xff, (iatAddress >>> 24) & 0xff,
    0x85, 0xc0, 0xa3,
  ];
  // mov dword [global], eax 紧跟 GetProcessHeap 调用之后，该 global 保存 CRT 堆句柄。
  const pos = findPattern(bytes, callSite);
  if (pos < 0) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const globalAddress = view.getUint32(pos + 9, true);
  if (globalAddress < pe.imageBase || globalAddress >= pe.imageBase + pe.sizeOfImage) return 0;
  return globalAddress;
}

function encodeKoe(koe) {
  const sjis = convert_sjis(koe);
  const bytes = new Uint8Array(sjis.length + 1);
  bytes.set(sjis);
  return bytes;
}

class ExtraAquesTalk {
  constructor(dllBytes, engineType, voice, options) {
    this.dllBytes = dllBytes;
    this.pe = parsePE(dllBytes.buffer);
    this.engineType = engineType;
    this.voice = voice;
    this.options = options;
    this.tracked = new Map();
    this.lastError = 0;
    this.tls = [];
    this.tlsNext = 0;
    this.heapHandleGlobal = findHeapHandleGlobal(dllBytes, this.pe);
  }

  async init() {
    const { wasmPath, disableJit } = this.options;
    let resolvedWasmPath = wasmPath ?? WASM_URL.href;
    if (
      typeof process !== "undefined" &&
      process.versions?.node &&
      resolvedWasmPath.startsWith("file://")
    ) {
      const { fileURLToPath } = await import("url");
      resolvedWasmPath = fileURLToPath(resolvedWasmPath);
    }

    this.emu = new V86Emu();
    await this.emu.init({
      wasmPath: resolvedWasmPath,
      disableJit: !!disableJit,
      memorySize: STACK_TOP,
    });
    this.heapUsed = 0;

    const syntheName = this.engineType === "aqtk2" ? "AquesTalk2_Synthe" : "AquesTalk_Synthe";
    const syntheRVA = this.pe.exports[syntheName];
    if (!syntheRVA) throw new Error(`DLL 中找不到导出函数 ${syntheName}`);
    this.syntheAddress = this.pe.imageBase + syntheRVA;

    this.loadImage();
    this.installHooks();

    this.retAddr = this.allocPersistent(NOP_SLED, 4);
    this.allocPersistent(ZERO_PAD, 4);

    if (this.engineType === "aqtk2") {
      this.phontAddr = this.allocPersistent(this.voice.phont, 16);
      this.preset = null;
    } else {
      this.phontAddr = 0;
      this.preset = this.voice.preset;
    }
    this.runBase = this.heapUsed;
    return this;
  }

  loadImage() {
    const emu = this.emu;
    const pe = this.pe;
    emu.mem_write(pe.imageBase, this.dllBytes.subarray(0, pe.sizeOfHeaders));
    for (const s of pe.sections) {
      if (s.sizeOfRawData > 0) {
        emu.mem_write(
          pe.imageBase + s.virtualAddress,
          this.dllBytes.subarray(s.pointerToRawData, s.pointerToRawData + s.sizeOfRawData)
        );
      }
    }
    // 跳过 CRT 初始化，直接给 CRT 堆句柄变量填上桩值；GetProcessHeap 桩返回同一个值。
    if (this.heapHandleGlobal) {
      emu.mem_write(this.heapHandleGlobal, to_bytes_uint32(FAKE_HEAP_HANDLE));
    }
  }

  installHooks() {
    const stubs = this.stubTable();
    const hooked = new Set();
    for (const name of HOOK_NAMES) {
      const imp = this.pe.imports.find((i) => i.name === name);
      if (!imp || hooked.has(imp.target)) continue;
      hooked.add(imp.target);
      this.emu.set_hook(imp.target, (emu) => stubs[name](emu), null);
    }
  }

  stubTable() {
    const arg = (emu, n) => get_arg(emu, n);
    const stdRet = (emu, nargs, value) => {
      const esp = reg_read_uint32(emu, REG_ESP);
      const retAddr = from_bytes_uint32(emu.mem_read(esp, 4));
      reg_write_uint32(emu, REG_EAX, value >>> 0);
      reg_write_uint32(emu, REG_ESP, (esp + 4 + nargs * 4) >>> 0);
      emu.set_eip(retAddr);
    };

    return {
      GetProcessHeap: (emu) => stdRet(emu, 0, FAKE_HEAP_HANDLE),
      HeapAlloc: (emu) => {
        const ptr = this.allocRun(arg(emu, 2), 16);
        stdRet(emu, 3, ptr);
      },
      HeapFree: (emu) => stdRet(emu, 3, 1),
      HeapReAlloc: (emu) => {
        const oldPtr = arg(emu, 2);
        const size = arg(emu, 3);
        const oldSize = this.tracked.get(oldPtr) || 0;
        const ptr = this.allocRun(size, 16);
        if (oldPtr && oldSize) {
          this.emu.mem_write(ptr, this.emu.mem_read(oldPtr, Math.min(oldSize, size)));
        }
        stdRet(emu, 4, ptr);
      },
      HeapSize: (emu) => {
        const size = this.tracked.get(arg(emu, 2));
        stdRet(emu, 3, size === undefined ? 0xffffffff : size);
      },
      GetLastError: (emu) => stdRet(emu, 0, this.lastError),
      SetLastError: (emu) => {
        this.lastError = arg(emu, 0);
        stdRet(emu, 1, 0);
      },
      TlsAlloc: (emu) => {
        const idx = this.tlsNext++;
        this.tls[idx] = 0;
        stdRet(emu, 0, idx);
      },
      TlsGetValue: (emu) => stdRet(emu, 1, this.tls[arg(emu, 0)] || 0),
      TlsSetValue: (emu) => {
        this.tls[arg(emu, 0)] = arg(emu, 1);
        stdRet(emu, 2, 1);
      },
      TlsFree: (emu) => {
        this.tls[arg(emu, 0)] = 0;
        stdRet(emu, 1, 1);
      },
      EnterCriticalSection: (emu) => stdRet(emu, 1, 0),
      LeaveCriticalSection: (emu) => stdRet(emu, 1, 0),
      InitializeCriticalSectionAndSpinCount: (emu) => stdRet(emu, 2, 1),
      DeleteCriticalSection: (emu) => stdRet(emu, 1, 0),
      InitializeSListHead: (emu) => {
        this.emu.mem_write(arg(emu, 0), new Uint8Array(8));
        stdRet(emu, 1, 0);
      },
      InterlockedFlushSList: (emu) => stdRet(emu, 1, 0),
      EncodePointer: (emu) => stdRet(emu, 1, arg(emu, 0)),
      DecodePointer: (emu) => stdRet(emu, 1, arg(emu, 0)),
      GetCurrentThreadId: (emu) => stdRet(emu, 0, 1),
      GetCurrentProcessId: (emu) => stdRet(emu, 0, 1),
      IsDebuggerPresent: (emu) => stdRet(emu, 0, 0),
    };
  }

  allocPersistent(bytes, align = 16) {
    const addr = this.allocRun(bytes.length, align);
    this.emu.mem_write(addr, bytes);
    return addr;
  }

  allocRun(size, align = 16) {
    if (size === 0) size = 1;
    const alignedUsed = (this.heapUsed + align - 1) & ~(align - 1);
    const address = HEAP_ADDR + alignedUsed;
    if (alignedUsed + size > HEAP_LEN) throw new Error("AquesTalk 模拟器堆空间不足");
    this.heapUsed = alignedUsed + size;
    this.tracked.set(address, size);
    return address;
  }

  clearRunHeap() {
    if (this.heapUsed > this.runBase) {
      this.emu.mem_write(HEAP_ADDR + this.runBase, new Uint8Array(this.heapUsed - this.runBase));
    }
    this.heapUsed = this.runBase;
    this.tracked.clear();
  }

  readU32(address) {
    return from_bytes_uint32(this.emu.mem_read(address, 4));
  }

  writeU32(address, value) {
    this.emu.mem_write(address, to_bytes_uint32(value >>> 0));
  }

  callSynthe(pushArgs) {
    const emu = this.emu;
    emu.set_eip(this.retAddr);
    pushArgs(emu);
    call(emu, this.syntheAddress);
    emu.emu_start(emu.get_eip(), this.retAddr);
    return reg_read_uint32(emu, REG_EAX);
  }

  run(koe, speed = 100) {
    const emu = this.emu;
    this.clearRunHeap();
    emu.reset_cpu();
    reg_write_uint32(emu, REG_ESP, STACK_TOP);
    this.loadImage();

    const sizeAddr = this.allocRun(4, 4);
    this.writeU32(sizeAddr, 0);
    const koeBytes = encodeKoe(koe);
    const koeAddr = this.allocRun(koeBytes.length, 16);
    emu.mem_write(koeAddr, koeBytes);

    const clampedSpeed = Math.max(50, Math.min(300, Math.round(speed)));
    let ret;
    if (this.engineType === "aqtk2") {
      ret = this.callSynthe((emu) => {
        push(emu, this.phontAddr);
        push(emu, sizeAddr);
        push(emu, clampedSpeed);
        push(emu, koeAddr);
      });
    } else {
      const voice = this.preset;
      const paramAddr = this.allocRun(28, 16);
      const param = [
        voice.bas,
        Math.max(50, Math.min(300, Math.round((voice.spd * clampedSpeed) / 100))),
        voice.vol,
        voice.pit,
        voice.acc,
        voice.lmd,
        voice.fsc,
      ];
      for (let i = 0; i < param.length; i++) this.writeU32(paramAddr + i * 4, param[i]);
      ret = this.callSynthe((emu) => {
        push(emu, sizeAddr);
        push(emu, koeAddr);
        push(emu, paramAddr);
      });
    }

    const size = this.readU32(sizeAddr);
    if (!ret) {
      throw new Error(`AquesTalk 合成失败，错误码: 0x${size.toString(16)}`);
    }
    return emu.mem_read(ret, size);
  }

  async destroy() {
    await this.emu.destroy();
  }
}

function toBytes(data) {
  if (data instanceof Uint8Array) return Uint8Array.from(data);
  return new Uint8Array(data).slice();
}

export async function createAquesTalk2(dllData, phontData, options = {}) {
  const dll = toBytes(dllData);
  disableAquesTalk2Eval(dll);
  const engine = new ExtraAquesTalk(dll, "aqtk2", { phont: toBytes(phontData) }, options);
  return engine.init();
}

export async function createAquesTalk10(dllData, presetName, options = {}) {
  const preset = AQTK10_PRESETS[presetName];
  if (!preset) throw new Error(`未知的 AquesTalk10 声种: ${presetName}`);
  const dll = toBytes(dllData);
  disableAquesTalk10Eval(dll);
  const engine = new ExtraAquesTalk(dll, "aqtk10", { preset }, options);
  return engine.init();
}

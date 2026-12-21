/**
 * Codes a person can scan: a QR code (byte mode, versions 1 to 6, error correction L or M, the mask with the lowest
 * penalty), a Code 128 barcode (set B, or set C for runs of digits, with its check symbol) and an EAN-13 (with its
 * check digit). Pure functions, no DOM, so `qr-code` draws a QR in squares, `dot-code` in dots, and `barcode` draws
 * the bars. The QR follows ISO/IEC 18004 the way Project Nayuki's reference encoder lays
 * it out. Text is encoded as UTF-8; level M holds up to 106 bytes and level L up to 134.
 */

// ---------------------------------------------------------------- QR

export type Ecl = "L" | "M";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

/** Error correction codewords per block, and blocks, for versions 1 to 6. Index 0 is unused. */
const ECC_PER_BLOCK: Record<Ecl, number[]> = { L: [-1, 7, 10, 15, 20, 26, 18], M: [-1, 10, 16, 26, 18, 24, 16] };
const BLOCKS: Record<Ecl, number[]> = { L: [-1, 1, 1, 1, 1, 1, 2], M: [-1, 1, 1, 1, 2, 2, 4] };
const FORMAT_BITS: Record<Ecl, number> = { L: 1, M: 0 };
/** The second alignment pattern's position for versions 2 to 6; the first is always at 6. */
const ALIGN: number[] = [-1, -1, 18, 22, 26, 30, 34];

export type Qr = { size: number; dark: boolean[][]; version: number };

/** The most bytes a code of each level holds, at version 6. */
export const QR_CAPACITY: Record<Ecl, number> = { L: 134, M: 106 };

/** True for a module inside one of the three finder eyes, the 7 by 7 squares a camera locks onto first. */
export function finderAt(size: number, x: number, y: number): boolean {
  return (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);
}

function rawModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2;
    result -= (25 * n - 10) * n - 55;
  }
  return result;
}

function dataCodewords(ver: number, ecl: Ecl): number {
  return Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ecl][ver]! * BLOCKS[ecl][ver]!;
}

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMul(result[j]!, root);
      if (j + 1 < result.length) result[j]! ^= result[j + 1]!;
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const result = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    divisor.forEach((coef, i) => (result[i]! ^= gfMul(coef, factor)));
  }
  return result;
}

/** Encodes text as UTF-8 in byte mode, in the smallest version from 1 to 6 that holds it. */
export function encodeQr(text: string, ecl: Ecl = "M"): Qr {
  const bytes = Array.from(new TextEncoder().encode(text));
  let ver = 1;
  for (; ver <= 6; ver++) if (4 + 8 + bytes.length * 8 <= dataCodewords(ver, ecl) * 8) break;
  if (ver > 6) throw new Error(`Too long for a small QR code: ${bytes.length} bytes, level ${ecl} holds ${QR_CAPACITY[ecl]}.`);

  // Mode, count, data, terminator, then pad bytes.
  const bits: number[] = [];
  const put = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  const capacity = dataCodewords(ver, ecl) * 8;
  put(0, Math.min(4, capacity - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  const codewords = interleave(data, ver, ecl);
  const size = ver * 4 + 17;
  const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, on: boolean) => {
    dark[y]![x] = on;
    fixed[y]![x] = true;
  };

  // Timing lines, finders with their separators, alignment.
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, dist !== 2 && dist !== 4);
      }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  if (ver >= 2) {
    const a = ALIGN[ver]!;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(a + dx, a + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  // Reserve the format areas now; they are written once the mask is chosen.
  drawFormat(set, size, ecl, 0);

  // Data, in the zigzag from the bottom right.
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!fixed[y]![x] && i < codewords.length * 8) {
          dark[y]![x] = ((codewords[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1;
          i++;
        }
      }
    }
  }

  // The mask with the lowest penalty.
  let best = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(dark, fixed, mask);
    drawFormat(set, size, ecl, mask);
    const score = penalty(dark);
    if (score < bestScore) {
      bestScore = score;
      best = mask;
    }
    applyMask(dark, fixed, mask);
  }
  applyMask(dark, fixed, best);
  drawFormat(set, size, ecl, best);
  return { size, dark, version: ver };
}

function interleave(data: number[], ver: number, ecl: Ecl): number[] {
  const numBlocks = BLOCKS[ecl][ver]!;
  const eccLen = ECC_PER_BLOCK[ecl][ver]!;
  const raw = Math.floor(rawModules(ver) / 8);
  const numShort = numBlocks - (raw % numBlocks);
  const shortLen = Math.floor(raw / numBlocks);
  const divisor = rsDivisor(eccLen);
  const blocks: number[][] = [];
  for (let b = 0, k = 0; b < numBlocks; b++) {
    const dat = data.slice(k, k + shortLen - eccLen + (b < numShort ? 0 : 1));
    k += dat.length;
    const ecc = rsRemainder(dat, divisor);
    if (b < numShort) dat.push(0);
    blocks.push(dat.concat(ecc));
  }
  const out: number[] = [];
  for (let i = 0; i < blocks[0]!.length; i++)
    blocks.forEach((block, j) => {
      if (i !== shortLen - eccLen || j >= numShort) out.push(block[i]!);
    });
  return out;
}

function drawFormat(set: (x: number, y: number, on: boolean) => void, size: number, ecl: Ecl, mask: number) {
  const data = (FORMAT_BITS[ecl] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = (i: number) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);
}

function applyMask(dark: boolean[][], fixed: boolean[][], mask: number) {
  const size = dark.length;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      if (fixed[y]![x]) continue;
      let flip: boolean;
      switch (mask) {
        case 0:
          flip = (x + y) % 2 === 0;
          break;
        case 1:
          flip = y % 2 === 0;
          break;
        case 2:
          flip = x % 3 === 0;
          break;
        case 3:
          flip = (x + y) % 3 === 0;
          break;
        case 4:
          flip = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
          break;
        case 5:
          flip = ((x * y) % 2) + ((x * y) % 3) === 0;
          break;
        case 6:
          flip = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
          break;
        default:
          flip = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
      }
      if (flip) dark[y]![x] = !dark[y]![x];
    }
}

/** The standard penalty: long runs, 2 by 2 blocks, finder-like patterns, and an uneven balance of dark and light. */
function penalty(dark: boolean[][]): number {
  const size = dark.length;
  let score = 0;
  const line = (get: (i: number) => boolean) => {
    let run = 1;
    let s = "";
    for (let i = 0; i < size; i++) {
      s += get(i) ? "1" : "0";
      if (i > 0 && get(i) === get(i - 1)) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
    for (let k = s.indexOf("1011101"); k !== -1; k = s.indexOf("1011101", k + 1)) {
      const before = s.slice(Math.max(0, k - 4), k);
      const after = s.slice(k + 7, k + 11);
      if ((k >= 4 && before === "0000") || (k + 11 <= size && after === "0000")) score += 40;
    }
  };
  for (let y = 0; y < size; y++) line((x) => dark[y]![x]!);
  for (let x = 0; x < size; x++) line((y) => dark[y]![x]!);
  for (let y = 0; y < size - 1; y++)
    for (let x = 0; x < size - 1; x++) {
      const c = dark[y]![x];
      if (c === dark[y]![x + 1] && c === dark[y + 1]![x] && c === dark[y + 1]![x + 1]) score += 3;
    }
  let darkCount = 0;
  for (const row of dark) for (const c of row) if (c) darkCount++;
  const total = size * size;
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  return score + Math.max(0, k) * 10;
}

// ---------------------------------------------------------------- Code 128

/** Code 128's 107 symbols as bar and space widths, bar first. 103 to 105 start sets A to C; 106 stops. */
const C128 = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 " +
  "123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 " +
  "232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 " +
  "313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 " +
  "111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
  "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 " +
  "114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112"
).split(" ");

/** Which Code 128 sets to use: B for every printable character, or auto to pack runs of four or more digits in C. */
export type Set128 = "B" | "auto";

/**
 * The symbol values of a Code 128: the start, the text, the check symbol and the stop. With `set` auto, runs of four
 * or more digits switch to set C, two digits a symbol, which is how a parcel label stays short. Characters outside
 * printable ASCII are dropped.
 */
export function code128Values(text: string, set: Set128 = "B"): number[] {
  const chars = Array.from(text).filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) <= 126);
  const values: number[] = [];
  const digitsAt = (i: number) => {
    let n = 0;
    while (i + n < chars.length && chars[i + n]! >= "0" && chars[i + n]! <= "9") n++;
    return n;
  };
  let mode: "B" | "C" = set === "auto" && digitsAt(0) >= 4 ? "C" : "B";
  values.push(mode === "C" ? 105 : 104);
  let i = 0;
  while (i < chars.length) {
    const run = digitsAt(i);
    if (set === "auto" && mode === "B" && run >= 4 && (run % 2 === 0 || i + run < chars.length)) {
      values.push(99);
      mode = "C";
    }
    if (mode === "C") {
      if (run >= 2) {
        values.push(Number(chars[i]! + chars[i + 1]!));
        i += 2;
        continue;
      }
      values.push(100);
      mode = "B";
    }
    values.push(chars[i]!.charCodeAt(0) - 32);
    i++;
  }
  const check = values.reduce((sum, v, k) => sum + v * (k === 0 ? 1 : k), 0) % 103;
  values.push(check, 106);
  return values;
}

/**
 * Code 128 with its check symbol, as the widths of every bar and space in modules, bar first. Set B by default; pass
 * `set` auto to pack runs of digits in set C.
 */
export function encode128(text: string, set: Set128 = "B"): number[] {
  return code128Values(text, set).flatMap((s) => Array.from(C128[s]!, Number));
}

/** The bars of a Code 128 as runs of modules: where each bar starts and how wide it is. */
export function bars128(text: string, set: Set128 = "B"): { x: number; w: number }[] {
  const widths = encode128(text, set);
  const out: { x: number; w: number }[] = [];
  let x = 0;
  widths.forEach((w, i) => {
    if (i % 2 === 0) out.push({ x, w });
    x += w;
  });
  return out;
}

/** The width of a Code 128 in modules, without its quiet zone. */
export function width128(text: string, set: Set128 = "B"): number {
  return encode128(text, set).reduce((a, b) => a + b, 0);
}

// ---------------------------------------------------------------- EAN-13

const EAN_L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const EAN_G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const EAN_R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
/** The parity of the left six digits, set by the first digit, which is not drawn as bars. */
const EAN_PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** The EAN-13 check digit for twelve digits: weights 1 and 3 from the left, to the next multiple of ten. */
export function eanCheck(twelve: string): number {
  if (!/^\d{12}$/.test(twelve)) throw new Error("EAN-13 needs twelve digits");
  let s = 0;
  for (let i = 0; i < 12; i++) s += Number(twelve[i]) * (i % 2 ? 3 : 1);
  return (10 - (s % 10)) % 10;
}

/** True for thirteen digits whose last is the right check digit. */
export function eanValid(thirteen: string): boolean {
  return /^\d{13}$/.test(thirteen) && eanCheck(thirteen.slice(0, 12)) === Number(thirteen[12]);
}

export type Ean13 = {
  /** The thirteen digits, the check digit last. */
  digits: string;
  /** 95 modules, 1 for a bar. */
  bits: string;
  /** For each module, whether it belongs to a guard, which prints a little longer. */
  guard: boolean[];
};

/**
 * EAN-13 as modules. Pass twelve digits and the check digit is added, or thirteen and it is checked. The left guard,
 * six digits in L or G by the first digit's parity, the centre guard, six digits in R, and the right guard.
 */
export function encodeEan13(digits: string): Ean13 {
  const clean = digits.replace(/\s/g, "");
  if (!/^\d{12,13}$/.test(clean)) throw new Error("EAN-13 needs twelve or thirteen digits");
  const twelve = clean.slice(0, 12);
  const full = twelve + eanCheck(twelve);
  if (clean.length === 13 && clean !== full) throw new Error(`EAN-13 check digit should be ${full[12]}`);
  const parity = EAN_PARITY[Number(full[0])]!;
  let bits = "101";
  const guard = [true, true, true];
  for (let i = 1; i <= 6; i++) {
    bits += (parity[i - 1] === "L" ? EAN_L : EAN_G)[Number(full[i])]!;
    guard.push(...Array<boolean>(7).fill(false));
  }
  bits += "01010";
  guard.push(...Array<boolean>(5).fill(true));
  for (let i = 7; i <= 12; i++) {
    bits += EAN_R[Number(full[i])]!;
    guard.push(...Array<boolean>(7).fill(false));
  }
  bits += "101";
  guard.push(true, true, true);
  return { digits: full, bits, guard };
}

/** The bars of an EAN-13 as runs of modules, each marked when it is a guard bar. */
export function barsEan13(digits: string): { x: number; w: number; guard: boolean }[] {
  const { bits, guard } = encodeEan13(digits);
  const out: { x: number; w: number; guard: boolean }[] = [];
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] !== "1") continue;
    const last = out[out.length - 1];
    if (last && last.x + last.w === i && last.guard === guard[i]) last.w++;
    else out.push({ x: i, w: 1, guard: guard[i]! });
  }
  return out;
}

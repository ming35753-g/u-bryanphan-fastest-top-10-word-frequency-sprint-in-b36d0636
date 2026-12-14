// Top-10 word frequency, tuned for low CPU time.
//
// The input is lowercase ASCII words separated by whitespace. Two counting
// paths, chosen by sampling the average word length at the start of file:
//
//  * Normal text: one scan over the raw bytes. A word of up to 11 letters
//    is packed into an exact integer key (base 27, digits 1..26), so the
//    word itself never becomes a string. Words of up to 3 letters count
//    in a direct array; longer ones (up to 11) count in a small
//    open-addressing table keyed by that integer. The table also stores a
//    shifted form of the key whose numeric order is exactly lexicographic
//    order, which makes tie-breaking a number comparison. Words over 11
//    letters are rare here and go through a Map keyed by the word.
//  * Long-word text: the native regex matcher plus a Map beats a
//    byte-at-a-time scan when words are long, so use that instead.
//
// Either way only the best ten are kept, ordered by count descending and
// then word ascending, and only those ten are turned back into text.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

let name = '';
for (const f of readdirSync(inDir)) {
  if (f.endsWith('.in')) { name = f; break; }
}
const buf = readFileSync(inDir + '/' + name);
const n = buf.length;

// Sample the first bytes: average letters per word decides the path.
let sampleLetters = 0;
let sampleWords = 0;
{
  const limit = n < 8192 ? n : 8192;
  let inWord = false;
  for (let i = 0; i < limit; i++) {
    const c = buf[i];
    if (c >= 97 && c <= 122) {
      sampleLetters++;
      if (!inWord) { sampleWords++; inWord = true; }
    } else {
      inWord = false;
    }
  }
}

let out = '';

if (sampleWords > 0 && sampleLetters > sampleWords * 14) {
  // Long words: native matching and a Map.
  const words = buf.toString('latin1').match(/[a-z]+/g) || [];
  const counts = new Map();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  out = topTen(counts);
} else {
  out = scanCount(buf, n);
}

writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', out === '' ? '' : out + '\n');

// Best ten of a word->count Map, as "word count" lines.
function topTen(counts) {
  const top = []; // [word, count], best first, worst last
  for (const [w, c] of counts) {
    if (top.length === 10) {
      const worst = top[9];
      if (c < worst[1] || (c === worst[1] && w > worst[0])) continue;
    }
    let i = top.length < 10 ? top.length : 9;
    while (i > 0 && (top[i - 1][1] < c || (top[i - 1][1] === c && top[i - 1][0] > w))) i--;
    top.splice(i, 0, [w, c]);
    if (top.length > 10) top.length = 10;
  }
  return top.map(([w, c]) => w + ' ' + c).join('\n');
}

function scanCount(buf, n) {
  // pow27[k] = 27^k. A word of length L <= 11 packs to
  //   acc = d0*27^(L-1) + ... + d(L-1)        (digits 1..26)
  // and acc * 27^(11-L) puts the digits in the top 11 base-27 places, so
  // comparing those shifted keys compares the words lexicographically
  // (a word that is a prefix of another has 0 where the other has a
  // digit, so it sorts first). Both stay below 27^11 < 2^53, hence exact.
  const pow27 = [1, 27, 729, 19683, 531441, 14348907, 387420489,
    10460353203, 282429536481, 7625597484987, 205891132094649,
    5559060566555523];

  // Direct counts for words of up to 3 letters: acc is at most 27^3 - 1
  // and distinct across lengths 1..3, so it indexes the array directly.
  const shortCounts = new Int32Array(19683);
  let anyShort = false;

  // Open-addressing table for words of 4..11 letters, sized from the
  // input length and doubled (rehashing only live entries) past half full.
  let size = 1024;
  while (size < n / 10 && size < 262144) size <<= 1;
  let mask = size - 1;
  let shift = 32 - Math.log2(size);
  let accs = new Float64Array(size); // packed word, 0 = empty slot
  let lexKeys = new Float64Array(size); // shifted key, for ordering
  let counts = new Int32Array(size);
  let usedList = new Int32Array(size); // live slot indices, for selection
  let used = 0;

  const longCounts = new Map(); // words over 11 letters

  let i = 0;
  while (i < n) {
    let c = buf[i];
    if (c < 97 || c > 122) { i++; continue; }
    const start = i;
    let acc = 0;
    // Pack up to the first 11 letters.
    do {
      acc = acc * 27 + (c - 96);
      i++;
      if (i >= n) break;
      c = buf[i];
    } while (c >= 97 && c <= 122 && i - start < 11);

    if (i < n && c >= 97 && c <= 122) {
      // A 12th letter follows: a long word, counted by its text.
      i++;
      while (i < n) {
        c = buf[i];
        if (c < 97 || c > 122) break;
        i++;
      }
      const w = buf.toString('latin1', start, i);
      longCounts.set(w, (longCounts.get(w) || 0) + 1);
      continue;
    }

    const len = i - start;
    if (len <= 3) {
      shortCounts[acc]++;
      anyShort = true;
      continue;
    }

    // Fibonacci hashing of the packed word's low 32 bits (which depend on
    // every letter) gives the home slot; linear probing resolves clashes.
    let idx = Math.imul(acc | 0, 0x9e3779b1) >>> shift;
    for (;;) {
      const a = accs[idx];
      if (a === acc) { counts[idx]++; break; }
      if (a === 0) {
        accs[idx] = acc;
        lexKeys[idx] = acc * pow27[11 - len];
        counts[idx] = 1;
        usedList[used++] = idx;
        if (used * 2 > size) {
          const oldAccs = accs, oldLex = lexKeys, oldCounts = counts, oldUsed = usedList;
          size <<= 1;
          mask = size - 1;
          shift--;
          accs = new Float64Array(size);
          lexKeys = new Float64Array(size);
          counts = new Int32Array(size);
          usedList = new Int32Array(size);
          for (let j = 0; j < used; j++) {
            const o = oldUsed[j];
            const aa = oldAccs[o];
            let x = Math.imul(aa | 0, 0x9e3779b1) >>> shift;
            while (accs[x] !== 0) x = (x + 1) & mask;
            accs[x] = aa;
            lexKeys[x] = oldLex[o];
            counts[x] = oldCounts[o];
            usedList[j] = x;
          }
        }
        break;
      }
      idx = (idx + 1) & mask;
    }
  }

  // Keep the best ten packed words: count descending, key ascending.
  const topKeys = [];
  const topCounts = [];
  const consider = (key, c) => {
    if (topKeys.length === 10) {
      const worstCount = topCounts[9];
      if (c < worstCount || (c === worstCount && key > topKeys[9])) return;
    }
    let t = topKeys.length < 10 ? topKeys.length : 9;
    while (t > 0 && (topCounts[t - 1] < c ||
        (topCounts[t - 1] === c && topKeys[t - 1] > key))) t--;
    topKeys.splice(t, 0, key);
    topCounts.splice(t, 0, c);
    if (topKeys.length > 10) { topKeys.length = 10; topCounts.length = 10; }
  };

  for (let j = 0; j < used; j++) {
    const idx = usedList[j];
    consider(lexKeys[idx], counts[idx]);
  }
  for (let a = 1; anyShort && a < 19683; a++) {
    const c = shortCounts[a];
    if (c === 0) continue;
    const len = a <= 26 ? 1 : a <= 728 ? 2 : 3;
    consider(a * pow27[11 - len], c);
  }

  // Decode only the surviving keys, then merge with the long words' own
  // best ten (the overall best ten lie in the union of the two lists).
  const merged = topKeys.map((key, j) => [decode(key), topCounts[j]]);
  if (longCounts.size > 0) {
    const longTop = topTen(longCounts);
    if (longTop !== '') {
      for (const line of longTop.split('\n')) {
        const sp = line.lastIndexOf(' ');
        merged.push([line.slice(0, sp), Number(line.slice(sp + 1))]);
      }
    }
    merged.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
  return merged.slice(0, 10).map(([w, c]) => w + ' ' + c).join('\n');
}

// Inverse of the packing: peel base-27 digits off the shifted key. The
// low places are zero padding for short words; real digits are 1..26.
function decode(key) {
  let s = '';
  while (key > 0) {
    const d = key % 27;
    key = (key - d) / 27;
    if (d > 0) s = String.fromCharCode(96 + d) + s;
  }
  return s;
}

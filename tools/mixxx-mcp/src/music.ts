// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Music theory helpers: Mixxx key numbers, Camelot wheel, harmonic
// compatibility, tempo matching and key-shift planning.

/**
 * Mixxx stores keys as ChromaticKey numbers (src/proto/keys.proto):
 * 0 = invalid, 1..12 = C major .. B major, 13..24 = C minor .. B minor.
 */
export interface Key {
  /** Pitch class of the tonic, 0 = C .. 11 = B. */
  pitchClass: number;
  minor: boolean;
}

const NOTE_NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

export function keyFromMixxx(value: number | null | undefined): Key | null {
  if (value == null || !Number.isFinite(value)) return null;
  const n = Math.round(value);
  if (n >= 1 && n <= 12) return { pitchClass: n - 1, minor: false };
  if (n >= 13 && n <= 24) return { pitchClass: n - 13, minor: true };
  return null;
}

export function keyToMixxx(key: Key): number {
  return (key.minor ? 13 : 1) + mod(key.pitchClass, 12);
}

export function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

export function keyName(key: Key | null): string {
  if (!key) return "unknown";
  return `${NOTE_NAMES[mod(key.pitchClass, 12)]}${key.minor ? "m" : ""}`;
}

/** Camelot number 1..12 and letter (A = minor, B = major). */
export function camelot(key: Key): { number: number; letter: "A" | "B"; code: string } {
  // Major keys: C = 8B, each fifth up adds one. Minor keys share the number
  // of their relative major (tonic + 3 semitones).
  const majorPc = key.minor ? mod(key.pitchClass + 3, 12) : key.pitchClass;
  const number = mod(7 * majorPc + 7, 12) + 1;
  const letter = key.minor ? "A" : "B";
  return { number, letter, code: `${number}${letter}` };
}

export function keyFromCamelot(code: string): Key | null {
  const m = /^\s*(\d{1,2})\s*([ABab])\s*$/.exec(code);
  if (!m) return null;
  const number = Number(m[1]);
  if (number < 1 || number > 12) return null;
  const minor = m[2].toUpperCase() === "A";
  // Invert number = 7*pc + 8 (mod 12, 1-based): pc = 7*(number - 8) mod 12.
  const majorPc = mod(7 * (number - 8), 12);
  return { pitchClass: minor ? mod(majorPc - 3, 12) : majorPc, minor };
}

/** Parse "Am", "A minor", "F#", "8A", "C# maj" ... */
export function parseKey(text: string | null | undefined): Key | null {
  if (!text) return null;
  const fromCamelot = keyFromCamelot(text);
  if (fromCamelot) return fromCamelot;
  const m = /^\s*([A-Ga-g])\s*([#b♯♭]?)\s*(m|min|minor|maj|major)?\s*$/.exec(text);
  if (!m) return null;
  const base: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let pc = base[m[1].toUpperCase()];
  if (m[2] === "#" || m[2] === "♯") pc += 1;
  if (m[2] === "b" || m[2] === "♭") pc -= 1;
  const quality = (m[3] ?? "").toLowerCase();
  return { pitchClass: mod(pc, 12), minor: quality.startsWith("m") && !quality.startsWith("maj") };
}

/** Shift a key by semitones. */
export function transpose(key: Key, semitones: number): Key {
  return { pitchClass: mod(key.pitchClass + Math.round(semitones), 12), minor: key.minor };
}

export interface Compatibility {
  score: number; // 0..1
  relation: string;
}

/** How well `b` mixes after `a`, on the Camelot wheel. */
export function harmonicCompatibility(a: Key | null, b: Key | null): Compatibility {
  if (!a || !b) return { score: 0.5, relation: "unknown key" };
  const ca = camelot(a);
  const cb = camelot(b);
  const step = mod(cb.number - ca.number, 12); // clockwise distance
  const sameLetter = ca.letter === cb.letter;
  if (sameLetter && step === 0) return { score: 1, relation: "same key" };
  if (!sameLetter && step === 0) return { score: 0.9, relation: "relative major/minor" };
  if (sameLetter && step === 1) return { score: 0.9, relation: "+1 (up a fifth, energy lift)" };
  if (sameLetter && step === 11) return { score: 0.9, relation: "-1 (down a fifth)" };
  if (sameLetter && step === 2) return { score: 0.65, relation: "+2 (energy boost)" };
  if (sameLetter && step === 10) return { score: 0.6, relation: "-2" };
  if (!sameLetter && (step === 1 || step === 11)) return { score: 0.6, relation: "diagonal" };
  if (sameLetter && step === 7) return { score: 0.55, relation: "+7 (semitone up, energy boost)" };
  if (!sameLetter && (step === 3 || step === 9)) return { score: 0.45, relation: "mood change" };
  return { score: 0.1, relation: "clash" };
}

export interface KeyShiftPlan {
  /** Semitones to apply to the incoming track (Mixxx `pitch` control). */
  semitones: number;
  resultingKey: Key;
  compatibility: Compatibility;
}

/**
 * Smallest pitch shift (within ±maxShift semitones) that makes `incoming`
 * harmonically compatible with `current`. Prefers a better match, then a
 * smaller shift.
 */
export function planKeyShift(current: Key | null, incoming: Key | null, maxShift = 2): KeyShiftPlan | null {
  if (!current || !incoming) return null;
  let best: KeyShiftPlan | null = null;
  for (let s = -maxShift; s <= maxShift; s++) {
    const resultingKey = transpose(incoming, s);
    const compatibility = harmonicCompatibility(current, resultingKey);
    // Penalize each semitone of shift so we only shift when it helps.
    const value = compatibility.score - Math.abs(s) * 0.08;
    const bestValue = best ? best.compatibility.score - Math.abs(best.semitones) * 0.08 : -Infinity;
    if (value > bestValue) best = { semitones: s, resultingKey, compatibility };
  }
  return best;
}

export interface TempoMatch {
  /** Target BPM for the incoming track. */
  targetBpm: number;
  /** Ratio applied to the incoming track's original BPM, 1 = unchanged. */
  ratio: number;
  /** Percent tempo change on the incoming track. */
  percent: number;
  /** "normal", "half" or "double": how the beats line up. */
  alignment: "normal" | "half" | "double";
  /** Pitch change in semitones if keylock is off. */
  semitonesIfUnlocked: number;
}

/** Tempo change needed to play `incomingBpm` at `currentBpm`, allowing half/double time. */
export function tempoMatch(currentBpm: number, incomingBpm: number): TempoMatch | null {
  if (!(currentBpm > 0) || !(incomingBpm > 0)) return null;
  const candidates: TempoMatch["alignment"][] = ["normal", "half", "double"];
  let best: TempoMatch | null = null;
  for (const alignment of candidates) {
    const effective = alignment === "half" ? incomingBpm / 2 : alignment === "double" ? incomingBpm * 2 : incomingBpm;
    const ratio = currentBpm / effective;
    const match: TempoMatch = {
      targetBpm: incomingBpm * ratio,
      ratio,
      percent: (ratio - 1) * 100,
      alignment,
      semitonesIfUnlocked: 12 * Math.log2(ratio),
    };
    if (!best || Math.abs(Math.log(ratio)) < Math.abs(Math.log(best.ratio))) best = match;
  }
  return best;
}

/** 0..1 score: 1 when BPMs match, 0 at `tolerancePercent` apart or more. */
export function tempoScore(currentBpm: number, incomingBpm: number, tolerancePercent = 8): number {
  const match = tempoMatch(currentBpm, incomingBpm);
  if (!match) return 0.5;
  return Math.max(0, 1 - Math.abs(match.percent) / tolerancePercent);
}

export function describeKey(key: Key | null): string {
  if (!key) return "unknown";
  return `${keyName(key)} (${camelot(key).code})`;
}

// AI-generated code (Claude, an AI agent): end.

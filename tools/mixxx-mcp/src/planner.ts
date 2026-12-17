// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Choosing what to play next and planning whole sets.

import { Track, summarizeTrack } from "./library.js";
import {
  describeKey,
  harmonicCompatibility,
  Key,
  planKeyShift,
  tempoMatch,
  tempoScore,
} from "./music.js";

export interface Reference {
  bpm: number;
  key: Key | null;
  genre?: string;
}

export interface SuggestOptions {
  /** Max tempo change in percent we are willing to apply. Default 8. */
  bpmTolerance?: number;
  /** Allow shifting the incoming key by up to this many semitones. Default 1. */
  maxKeyShift?: number;
  /** Desired tempo direction for the set: steer toward this BPM. */
  targetBpm?: number;
  /** Prefer the same genre. */
  sameGenre?: boolean;
  excludeIds?: Set<number>;
  limit?: number;
}

export interface Suggestion {
  track: ReturnType<typeof summarizeTrack>;
  trackId: number;
  score: number;
  tempo: string;
  key: string;
  keyShift: number;
  reasons: string[];
}

export function analyzePair(from: Reference, to: Track, options: SuggestOptions = {}) {
  const tolerance = options.bpmTolerance ?? 8;
  const maxShift = options.maxKeyShift ?? 1;
  const tempo = tempoMatch(from.bpm, to.bpm);
  const directKey = harmonicCompatibility(from.key, to.key);
  const shift = maxShift > 0 ? planKeyShift(from.key, to.key, maxShift) : null;
  const useShift = shift && shift.semitones !== 0 && shift.compatibility.score > directKey.score + 0.05;
  const keyScore = useShift ? shift.compatibility.score - 0.05 * Math.abs(shift.semitones) : directKey.score;
  const tScore = tempoScore(from.bpm, to.bpm, tolerance);

  let score = 0.5 * keyScore + 0.4 * tScore;
  const reasons: string[] = [];
  if (tempo) {
    const half = tempo.alignment !== "normal" ? ` (${tempo.alignment}-time)` : "";
    reasons.push(`tempo ${tempo.percent >= 0 ? "+" : ""}${tempo.percent.toFixed(1)}%${half}`);
    if (Math.abs(tempo.percent) > tolerance) reasons.push(`over the ±${tolerance}% tempo limit`);
  } else {
    reasons.push("BPM unknown");
  }
  if (useShift && shift) {
    reasons.push(
      `key ${describeKey(to.key)} shifted ${shift.semitones > 0 ? "+" : ""}${shift.semitones} -> ` +
        `${describeKey(shift.resultingKey)}: ${shift.compatibility.relation}`,
    );
  } else {
    reasons.push(`key ${describeKey(to.key)}: ${directKey.relation}`);
  }
  if (options.targetBpm && from.bpm > 0 && to.bpm > 0) {
    // Reward moving toward the target tempo.
    const before = Math.abs(options.targetBpm - from.bpm);
    const after = Math.abs(options.targetBpm - to.bpm);
    const toward = before > 0.5 ? Math.max(-1, Math.min(1, (before - after) / before)) : after < 1 ? 0.5 : -0.5;
    score += 0.1 * toward;
    if (toward > 0.2) reasons.push(`moves toward ${options.targetBpm} BPM`);
  } else {
    score += 0.05;
  }
  if (from.genre && to.genre) {
    const same = from.genre.toLowerCase() === to.genre.toLowerCase();
    if (same) {
      score += options.sameGenre ? 0.1 : 0.05;
      reasons.push(`same genre (${to.genre})`);
    } else if (options.sameGenre) {
      score -= 0.1;
    }
  }
  score += Math.min(0.05, (to.rating || 0) * 0.01);
  return {
    score: Math.round(score * 1000) / 1000,
    keyShift: useShift && shift ? shift.semitones : 0,
    tempo,
    reasons,
  };
}

export function suggestNext(from: Reference, candidates: Track[], options: SuggestOptions = {}): Suggestion[] {
  const tolerance = options.bpmTolerance ?? 8;
  const results: Suggestion[] = [];
  for (const track of candidates) {
    if (options.excludeIds?.has(track.id)) continue;
    if (!(track.bpm > 0)) continue;
    const analysis = analyzePair(from, track, options);
    if (analysis.tempo && Math.abs(analysis.tempo.percent) > tolerance) continue;
    results.push({
      track: summarizeTrack(track),
      trackId: track.id,
      score: analysis.score,
      tempo: analysis.reasons[0],
      key: analysis.reasons.find((r) => r.startsWith("key")) ?? "",
      keyShift: analysis.keyShift,
      reasons: analysis.reasons,
    });
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, options.limit ?? 10);
}

export interface PlanOptions extends SuggestOptions {
  count: number;
  /** BPM at the start and end of the set; the plan ramps between them. */
  startBpm?: number;
  endBpm?: number;
}

export interface PlannedTrack {
  position: number;
  trackId: number;
  track: ReturnType<typeof summarizeTrack>;
  transition?: { score: number; keyShift: number; notes: string[] };
}

/**
 * Greedy set planner: from a seed, repeatedly pick the best-scoring next
 * track while steering the tempo along a start->end BPM ramp.
 */
export function planSet(seed: Track, pool: Track[], options: PlanOptions): PlannedTrack[] {
  const plan: PlannedTrack[] = [{ position: 1, trackId: seed.id, track: summarizeTrack(seed) }];
  const used = new Set<number>([seed.id, ...(options.excludeIds ?? [])]);
  let current: Reference = { bpm: seed.bpm, key: seed.key, genre: seed.genre };
  const startBpm = options.startBpm ?? seed.bpm;
  const endBpm = options.endBpm ?? startBpm;

  for (let i = 1; i < options.count; i++) {
    const progress = options.count > 1 ? i / (options.count - 1) : 1;
    const targetBpm = startBpm + (endBpm - startBpm) * progress;
    const [best] = suggestNext(current, pool, { ...options, targetBpm, excludeIds: used, limit: 1 });
    if (!best) break;
    const track = pool.find((t) => t.id === best.trackId)!;
    used.add(track.id);
    plan.push({
      position: i + 1,
      trackId: track.id,
      track: summarizeTrack(track),
      transition: { score: best.score, keyShift: best.keyShift, notes: best.reasons },
    });
    // After a key shift the track plays in the shifted key.
    current = {
      bpm: track.bpm,
      key: best.keyShift && track.key
        ? { pitchClass: (track.key.pitchClass + best.keyShift + 12) % 12, minor: track.key.minor }
        : track.key,
      genre: track.genre,
    };
  }
  return plan;
}

// AI-generated code (Claude, an AI agent): end.

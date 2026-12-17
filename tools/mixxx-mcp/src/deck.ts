// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Reading and summarizing the live state of decks and the mixer.

import { ControlKey, MixxxClient } from "./client.js";
import { camelot, describeKey, Key, keyFromMixxx } from "./music.js";

export const MAIN = "[Master]";

export function deckGroup(deck: number): string {
  return `[Channel${deck}]`;
}
export function eqGroup(deck: number): string {
  return `[EqualizerRack1_${deckGroup(deck)}_Effect1]`;
}
export function filterGroup(deck: number): string {
  return `[QuickEffectRack1_${deckGroup(deck)}]`;
}

// Control names read for every deck, in this order.
const DECK_KEYS = [
  "track_loaded",
  "play",
  "playposition",
  "duration",
  "track_samples",
  "track_samplerate",
  "bpm",
  "file_bpm",
  "rate",
  "rateRange",
  "keylock",
  "key",
  "file_key",
  "pitch",
  "sync_enabled",
  "sync_leader",
  "volume",
  "pregain",
  "pfl",
  "orientation",
  "loop_enabled",
  "beatloop_size",
  "beat_distance",
  "end_of_track",
  "intro_start_position",
  "intro_end_position",
  "outro_start_position",
  "outro_end_position",
  "cue_point",
  "quantize",
] as const;

type DeckKey = (typeof DECK_KEYS)[number];

export interface DeckState {
  deck: number;
  group: string;
  loaded: boolean;
  playing: boolean;
  track: {
    id: number | null;
    artist: string;
    title: string;
    location: string;
  } | null;
  position: number; // seconds
  duration: number; // seconds
  remaining: number; // seconds, at the current tempo
  fraction: number; // 0..1
  bpm: number; // current (after tempo change)
  fileBpm: number;
  tempoPercent: number;
  keylock: boolean;
  key: Key | null; // current musical key
  fileKey: Key | null;
  pitchSemitones: number;
  sync: boolean;
  syncLeader: boolean;
  volume: number;
  pregain: number;
  eq: { low: number; mid: number; high: number };
  filter: number; // 0.5 = neutral, <0.5 low-pass, >0.5 high-pass
  headphones: boolean;
  orientation: "left" | "center" | "right";
  loop: { enabled: boolean; beats: number };
  beatDistance: number; // 0..1 through the current beat
  secondsPerBeat: number;
  cues: {
    mainCue: number | null;
    introStart: number | null;
    introEnd: number | null;
    outroStart: number | null;
    outroEnd: number | null;
  };
  quantize: boolean;
  endOfTrack: boolean;
}

export async function readDeck(client: MixxxClient, deck: number): Promise<DeckState> {
  const group = deckGroup(deck);
  const keys: ControlKey[] = DECK_KEYS.map((k) => [group, k]);
  keys.push(
    [eqGroup(deck), "parameter1"],
    [eqGroup(deck), "parameter2"],
    [eqGroup(deck), "parameter3"],
    [filterGroup(deck), "super1"],
  );
  const values = await client.get(keys);
  const v = (k: DeckKey): number => {
    const value = values[DECK_KEYS.indexOf(k)];
    return value == null ? 0 : value;
  };
  const n = DECK_KEYS.length;
  const sampleRate = v("track_samplerate");
  const toSeconds = (samples: number): number | null =>
    samples >= 0 && sampleRate > 0 ? samples / (2 * sampleRate) : null;

  const loaded = v("track_loaded") > 0;
  const duration = v("duration");
  const fraction = v("playposition");
  const position = Math.max(0, fraction * duration);
  const bpm = v("bpm");
  const fileBpm = v("file_bpm");
  const speed = fileBpm > 0 && bpm > 0 ? bpm / fileBpm : 1;
  const orientationValue = v("orientation");

  let track: DeckState["track"] = null;
  if (loaded) {
    const info = await client.track(group);
    if (info.loaded) {
      track = {
        id: info.trackId ?? null,
        artist: info.artist ?? "",
        title: info.title ?? "",
        location: info.location ?? "",
      };
    }
  }

  return {
    deck,
    group,
    loaded,
    playing: v("play") > 0,
    track,
    position,
    duration,
    remaining: Math.max(0, (duration - position) / speed),
    fraction,
    bpm,
    fileBpm,
    tempoPercent: (speed - 1) * 100,
    keylock: v("keylock") > 0,
    key: keyFromMixxx(v("key")),
    fileKey: keyFromMixxx(v("file_key")),
    pitchSemitones: v("pitch"),
    sync: v("sync_enabled") > 0,
    syncLeader: v("sync_leader") > 0,
    volume: v("volume"),
    pregain: v("pregain"),
    eq: { low: values[n] ?? 1, mid: values[n + 1] ?? 1, high: values[n + 2] ?? 1 },
    filter: values[n + 3] ?? 0.5,
    headphones: v("pfl") > 0,
    orientation: orientationValue === 0 ? "left" : orientationValue === 2 ? "right" : "center",
    loop: { enabled: v("loop_enabled") > 0, beats: v("beatloop_size") },
    beatDistance: v("beat_distance"),
    secondsPerBeat: bpm > 0 ? 60 / bpm : 0,
    cues: {
      mainCue: toSeconds(v("cue_point")),
      introStart: toSeconds(v("intro_start_position")),
      introEnd: toSeconds(v("intro_end_position")),
      outroStart: toSeconds(v("outro_start_position")),
      outroEnd: toSeconds(v("outro_end_position")),
    },
    quantize: v("quantize") > 0,
    endOfTrack: v("end_of_track") > 0,
  };
}

export async function numDecks(client: MixxxClient): Promise<number> {
  const value = await client.getOne("[App]", "num_decks");
  return value && value > 0 ? value : (await client.ping()).numDecks;
}

export async function readMixer(client: MixxxClient) {
  const [crossfader, mainGain, headMix] = await client.get([
    [MAIN, "crossfader"],
    [MAIN, "gain"],
    [MAIN, "headMix"],
  ]);
  return { crossfader: crossfader ?? 0, mainGain: mainGain ?? 1, headMix: headMix ?? 0 };
}

const round = (x: number, digits = 2) => Math.round(x * 10 ** digits) / 10 ** digits;

/** Compact, human/LLM-friendly view of a deck. */
export function summarizeDeck(s: DeckState) {
  if (!s.loaded) return { deck: s.deck, loaded: false };
  return {
    deck: s.deck,
    track: s.track ? `${s.track.artist} - ${s.track.title}`.replace(/^ - /, "") : "(unknown)",
    trackId: s.track?.id ?? null,
    playing: s.playing,
    position: `${fmt(s.position)} / ${fmt(s.duration)}`,
    remaining: fmt(s.remaining),
    remainingSeconds: round(s.remaining, 1),
    bpm: round(s.bpm),
    originalBpm: round(s.fileBpm),
    tempoPercent: round(s.tempoPercent),
    key: describeKey(s.key),
    originalKey: describeKey(s.fileKey),
    camelot: s.key ? camelot(s.key).code : null,
    pitchSemitones: round(s.pitchSemitones),
    keylock: s.keylock,
    sync: s.sync,
    syncLeader: s.syncLeader,
    volume: round(s.volume),
    eq: { low: round(s.eq.low), mid: round(s.eq.mid), high: round(s.eq.high) },
    filter: round(s.filter),
    loop: s.loop.enabled ? `${s.loop.beats} beats` : "off",
    orientation: s.orientation,
    cues: Object.fromEntries(
      Object.entries(s.cues)
        .filter(([, value]) => value != null)
        .map(([name, value]) => [name, fmt(value as number)]),
    ),
  };
}

export function fmt(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "?";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// AI-generated code (Claude, an AI agent): end.

// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Beat-aware, timed transitions between two decks, run inside the MCP
// server so they stay smooth regardless of how fast Claude responds.

import { ControlSet, MixxxClient } from "./client.js";
import { deckGroup, DeckState, eqGroup, filterGroup, MAIN, readDeck } from "./deck.js";
import { describeKey, planKeyShift } from "./music.js";

export type TransitionStyle = "crossfade" | "bass_swap" | "filter" | "cut";
export type KeyMatchMode = "auto" | "sync" | "off";
export type StartMode = "now" | "next_beat" | "outro" | "auto";

export interface PrepareOptions {
  /** Lock tempo of the incoming deck to the outgoing deck with Mixxx sync. */
  matchTempo?: boolean;
  /** auto = smallest pitch shift for a harmonic match; sync = Mixxx sync_key; off = original key. */
  matchKey?: KeyMatchMode;
  /** Where to cue the incoming track: its intro start, main cue, or a time in seconds. */
  cueAt?: "intro" | "cue" | "start" | number;
}

export interface TransitionOptions extends PrepareOptions {
  from: number;
  to: number;
  style?: TransitionStyle;
  /** Length in bars (4 beats each). Ignored for "cut". */
  bars?: number;
  /** When to start. "auto" = so the mix finishes at the outgoing outro/end. */
  start?: StartMode;
}

export interface TransitionStatus {
  id: number;
  from: number;
  to: number;
  style: TransitionStyle;
  bars: number;
  phase: "waiting" | "mixing" | "done" | "cancelled" | "failed";
  progress: number; // 0..1
  startsInSeconds?: number;
  durationSeconds: number;
  notes: string[];
  error?: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** Seconds a transition of `bars` takes at `bpm`. */
export function transitionSeconds(bars: number, bpm: number): number {
  return bpm > 0 ? (bars * 4 * 60) / bpm : bars * 2;
}

/** Control values for each style at progress t (0..1). */
export function styleFrame(style: TransitionStyle, from: number, to: number, t: number): ControlSet[] {
  const out = deckGroup(from);
  const inc = deckGroup(to);
  const outEq = eqGroup(from);
  const incEq = eqGroup(to);
  const outFx = filterGroup(from);
  const incFx = filterGroup(to);
  t = clamp01(t);
  switch (style) {
    case "cut":
      return [
        [inc, "volume", 1],
        [out, "volume", 0],
      ];
    case "crossfade": {
      // Equal-power crossfade keeps loudness steady through the middle.
      return [
        [inc, "volume", Math.sin((t * Math.PI) / 2)],
        [out, "volume", Math.cos((t * Math.PI) / 2)],
      ];
    }
    case "bass_swap": {
      // First half: bring the incoming track in without its bass.
      // Middle: swap basses on the beat. Second half: fade the outgoing track.
      const firstHalf = t < 0.5;
      const u = firstHalf ? t / 0.5 : (t - 0.5) / 0.5;
      return [
        [inc, "volume", firstHalf ? Math.sin((u * Math.PI) / 2) : 1],
        [incEq, "parameter1", firstHalf ? 0 : 1],
        [outEq, "parameter1", firstHalf ? 1 : 0],
        [out, "volume", firstHalf ? 1 : Math.cos((u * Math.PI) / 2)],
        [outEq, "parameter3", firstHalf ? 1 : 1 - 0.5 * u],
      ];
    }
    case "filter": {
      // Outgoing sweeps into a low-pass, incoming opens up from a high-pass.
      const incVol = Math.min(1, t * 2);
      const outVol = t < 0.5 ? 1 : Math.cos(((t - 0.5) / 0.5) * (Math.PI / 2));
      return [
        [out, "volume", outVol],
        [inc, "volume", incVol],
        [outFx, "super1", 0.5 - 0.42 * t],
        [incFx, "super1", 0.92 - 0.42 * t],
      ];
    }
  }
}

function resetChannel(deck: number, volume: number): ControlSet[] {
  return [
    [deckGroup(deck), "volume", volume],
    [eqGroup(deck), "parameter1", 1],
    [eqGroup(deck), "parameter2", 1],
    [eqGroup(deck), "parameter3", 1],
    [filterGroup(deck), "super1", 0.5],
  ];
}

/**
 * Get the incoming deck ready: silent, cued, tempo-locked and key-matched to
 * the outgoing deck. Returns notes describing what was done.
 */
export async function prepareIncoming(
  client: MixxxClient,
  from: number,
  to: number,
  options: PrepareOptions = {},
): Promise<string[]> {
  const notes: string[] = [];
  const out = await readDeck(client, from);
  let inc = await readDeck(client, to);
  if (!inc.loaded) throw new Error(`Deck ${to} has no track loaded`);
  if (inc.playing) notes.push(`Deck ${to} was already playing; left it running.`);

  const set: ControlSet[] = [...resetChannel(to, 0), [deckGroup(to), "keylock", 1], [deckGroup(to), "quantize", 1]];
  await client.set(set);

  // Cue point.
  if (!inc.playing) {
    const cueAt = options.cueAt ?? "intro";
    let seconds = 0;
    if (typeof cueAt === "number") seconds = cueAt;
    else if (cueAt === "intro") seconds = inc.cues.introStart ?? inc.cues.mainCue ?? 0;
    else if (cueAt === "cue") seconds = inc.cues.mainCue ?? 0;
    if (inc.duration > 0) {
      await client.setOne(deckGroup(to), "playposition", clamp01(seconds / inc.duration));
      notes.push(`Cued deck ${to} at ${seconds.toFixed(1)}s.`);
    }
  }

  // Tempo.
  if (options.matchTempo ?? true) {
    if (out.loaded && out.bpm > 0) {
      // Outgoing first so it stays the tempo leader.
      await client.setOne(deckGroup(from), "sync_enabled", 1);
      await client.setOne(deckGroup(to), "sync_enabled", 1);
      notes.push(`Tempo locked: deck ${to} follows deck ${from} at ${out.bpm.toFixed(2)} BPM (keylock on).`);
    }
  }

  // Key.
  const matchKey = options.matchKey ?? "auto";
  if (matchKey === "sync") {
    await client.press(deckGroup(to), "sync_key");
    notes.push(`Key synced to deck ${from} with Mixxx sync_key.`);
  } else if (matchKey === "auto") {
    const plan = planKeyShift(out.key, inc.fileKey);
    if (plan) {
      await client.setOne(deckGroup(to), "pitch", plan.semitones);
      notes.push(
        plan.semitones === 0
          ? `Keys already compatible: ${describeKey(out.key)} -> ${describeKey(inc.fileKey)} (${plan.compatibility.relation}).`
          : `Shifted deck ${to} by ${plan.semitones > 0 ? "+" : ""}${plan.semitones} semitone(s): ` +
              `${describeKey(inc.fileKey)} -> ${describeKey(plan.resultingKey)} (${plan.compatibility.relation} with ${describeKey(out.key)}).`,
      );
    } else {
      notes.push("Key unknown on one of the decks; left the pitch alone.");
    }
  } else {
    await client.setOne(deckGroup(to), "pitch", 0);
  }

  // Make sure the crossfader lets both decks through.
  inc = await readDeck(client, to);
  if (out.orientation !== inc.orientation) {
    const [crossfader] = await client.get([[MAIN, "crossfader"]]);
    if (crossfader != null && Math.abs(crossfader) > 0.05) {
      await client.setOne(MAIN, "crossfader", 0);
      notes.push("Centered the crossfader so both decks are audible; mixing uses channel faders.");
    }
  }
  return notes;
}

/** Wait until the outgoing deck crosses a beat boundary. */
async function waitForBeat(client: MixxxClient, deck: number, timeoutMs = 3000) {
  const group = deckGroup(deck);
  let previous = (await client.getOne(group, "beat_distance")) ?? 0;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await sleep(5);
    const current = (await client.getOne(group, "beat_distance")) ?? 0;
    if (current < previous - 0.5) return;
    previous = current;
  }
}

export class TransitionManager {
  private nextId = 1;
  private current: { status: TransitionStatus; cancel: "none" | "complete" | "revert" } | null = null;
  readonly history: TransitionStatus[] = [];

  constructor(private readonly client: MixxxClient) {}

  get active(): TransitionStatus | null {
    const s = this.current?.status;
    return s && (s.phase === "waiting" || s.phase === "mixing") ? s : null;
  }

  status(): TransitionStatus | null {
    return this.current?.status ?? this.history.at(-1) ?? null;
  }

  cancel(mode: "complete" | "revert" = "complete"): boolean {
    if (!this.active || !this.current) return false;
    this.current.cancel = mode;
    return true;
  }

  /**
   * Prepare and start a transition. Resolves once it is scheduled (not when
   * it finishes); poll status() to follow it.
   */
  async start(options: TransitionOptions): Promise<TransitionStatus> {
    if (this.active) throw new Error(`Transition ${this.active.id} is still running; cancel it first.`);
    if (options.from === options.to) throw new Error("from and to must be different decks");
    const style = options.style ?? "bass_swap";
    const bars = style === "cut" ? 0 : Math.max(1, options.bars ?? (style === "crossfade" ? 8 : 16));

    const out = await readDeck(this.client, options.from);
    if (!out.loaded || !out.playing) throw new Error(`Deck ${options.from} is not playing`);
    const notes = await prepareIncoming(this.client, options.from, options.to, options);
    const durationSeconds = style === "cut" ? 0 : transitionSeconds(bars, out.bpm);

    const status: TransitionStatus = {
      id: this.nextId++,
      from: options.from,
      to: options.to,
      style,
      bars,
      phase: "waiting",
      progress: 0,
      durationSeconds,
      notes,
    };
    this.current = { status, cancel: "none" };
    void this.run(status, options.start ?? "next_beat").catch((error) => {
      status.phase = "failed";
      status.error = String(error?.message ?? error);
    }).finally(() => {
      this.history.push(status);
      if (this.history.length > 50) this.history.shift();
    });
    return status;
  }

  /** Seconds before the end of `out` at which an "auto" transition should start. */
  static autoStartRemaining(out: DeckState, durationSeconds: number): number {
    const speed = out.fileBpm > 0 && out.bpm > 0 ? out.bpm / out.fileBpm : 1;
    const margin = out.secondsPerBeat * 2; // finish a little before the very end
    if (out.cues.outroStart != null && out.cues.outroStart > 0) {
      const outroRemaining = Math.max(0, (out.duration - out.cues.outroStart) / speed);
      if (outroRemaining >= durationSeconds * 0.6) return Math.max(outroRemaining, durationSeconds + margin);
    }
    return durationSeconds + margin;
  }

  private async run(status: TransitionStatus, start: StartMode) {
    const { client } = this;
    const entry = this.current!;

    // Wait for the start point.
    if (start === "outro" || start === "auto") {
      for (;;) {
        if (entry.cancel !== "none") break;
        const out = await readDeck(client, status.from);
        if (!out.playing) throw new Error(`Deck ${status.from} stopped before the transition started`);
        let startAt: number;
        if (start === "outro" && out.cues.outroStart != null) {
          const speed = out.fileBpm > 0 && out.bpm > 0 ? out.bpm / out.fileBpm : 1;
          startAt = Math.max(0, (out.duration - out.cues.outroStart) / speed);
        } else {
          startAt = TransitionManager.autoStartRemaining(out, status.durationSeconds);
        }
        status.startsInSeconds = Math.max(0, out.remaining - startAt);
        if (out.remaining <= startAt) break;
        await sleep(status.startsInSeconds > 5 ? 500 : 20);
      }
    }
    if (entry.cancel === "revert") {
      await client.set([...resetChannel(status.to, 0)]);
      status.phase = "cancelled";
      return;
    }
    if (start !== "now") await waitForBeat(client, status.from);
    status.startsInSeconds = 0;

    // Go.
    await client.setOne(deckGroup(status.to), "play", 1);
    status.phase = "mixing";
    const began = Date.now();
    const durationMs = status.durationSeconds * 1000;
    while (entry.cancel === "none") {
      const t = durationMs > 0 ? (Date.now() - began) / durationMs : 1;
      status.progress = clamp01(t);
      await client.set(styleFrame(status.style, status.from, status.to, t));
      if (t >= 1) break;
      await sleep(40);
    }

    // `cancel` can change while we await above, so read it fresh.
    const cancelMode = entry.cancel as "none" | "complete" | "revert";
    if (cancelMode === "revert") {
      await client.set([[deckGroup(status.to), "play", 0], ...resetChannel(status.to, 0), ...resetChannel(status.from, 1)]);
      status.phase = "cancelled";
      return;
    }

    // Finish: incoming fully in, outgoing stopped and reset.
    await client.set([
      ...resetChannel(status.to, 1),
      [deckGroup(status.from), "play", 0],
      [deckGroup(status.from), "sync_enabled", 0],
    ]);
    await client.set(resetChannel(status.from, 1));
    status.progress = 1;
    status.phase = "done";
    if (cancelMode === "complete") status.notes.push("Finished early on request.");
  }
}

// AI-generated code (Claude, an AI agent): end.

// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Autopilot: plays a queue (or picks tracks itself), preloads the next
// track, matches tempo and key, and mixes at the right moment.

import { MixxxClient } from "./client.js";
import { deckGroup, readDeck, summarizeDeck } from "./deck.js";
import { Library, Track } from "./library.js";
import { suggestNext } from "./planner.js";
import { KeyMatchMode, TransitionManager, TransitionStyle } from "./transitions.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface AutopilotSettings {
  decks: [number, number];
  style: TransitionStyle;
  bars: number;
  matchKey: KeyMatchMode;
  /** When the queue runs out, pick compatible tracks from the library. */
  autoSelect: boolean;
  /** After a mix: "native" eases back to the track's own BPM, "hold" keeps tempo, or a number = target BPM. */
  tempo: "native" | "hold" | number;
  /** Seconds used to ease the tempo after a mix. */
  tempoRampSeconds: number;
  bpmTolerance: number;
  /** Only pick from this crate or playlist when auto-selecting. */
  pool?: { kind: "crate" | "playlist"; name: string };
}

export interface AutopilotEvent {
  at: string;
  message: string;
}

/** Ease a deck's BPM to `targetBpm` over `seconds`, without sync. */
export async function rampTempo(client: MixxxClient, deck: number, targetBpm: number, seconds: number, isCancelled = () => false) {
  const group = deckGroup(deck);
  const startBpm = (await client.getOne(group, "bpm")) ?? 0;
  if (!(startBpm > 0) || !(targetBpm > 0)) return;
  await client.setOne(group, "sync_enabled", 0);
  const steps = Math.max(1, Math.round((seconds * 1000) / 100));
  for (let i = 1; i <= steps; i++) {
    if (isCancelled()) return;
    const bpm = startBpm + ((targetBpm - startBpm) * i) / steps;
    await client.setOne(group, "bpm", bpm);
    await sleep(100);
  }
}

export class Autopilot {
  settings: AutopilotSettings = {
    decks: [1, 2],
    style: "bass_swap",
    bars: 16,
    matchKey: "auto",
    autoSelect: true,
    tempo: "native",
    tempoRampSeconds: 30,
    bpmTolerance: 8,
  };
  queue: number[] = [];
  readonly played: number[] = [];
  readonly events: AutopilotEvent[] = [];
  private running = false;
  private loop: Promise<void> | null = null;
  private preparedFor = new Map<number, number>(); // deck -> track id prepared there
  private ramping = false;
  private loopNoticeFor = new Set<number>();

  constructor(
    private readonly client: MixxxClient,
    private readonly library: Library,
    private readonly transitions: TransitionManager,
  ) {}

  get isRunning() {
    return this.running;
  }

  private log(message: string) {
    this.events.push({ at: new Date().toISOString(), message });
    if (this.events.length > 200) this.events.shift();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.log("Autopilot on");
    this.loop = this.run().catch((error) => {
      this.log(`Autopilot stopped by error: ${error?.message ?? error}`);
      this.running = false;
    });
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    this.log("Autopilot off");
    await this.loop;
  }

  private candidatePool(): Track[] {
    const pool = this.settings.pool;
    return pool ? this.library.collection(pool.kind, pool.name) : this.library.allTracks();
  }

  /** Pick the next track to play when the queue is empty. */
  private pickNext(reference: { bpm: number; key: any; genre?: string }): number | null {
    const exclude = new Set<number>([...this.played, ...this.queue]);
    const target = typeof this.settings.tempo === "number" ? this.settings.tempo : undefined;
    const [best] = suggestNext(reference, this.candidatePool(), {
      bpmTolerance: this.settings.bpmTolerance,
      excludeIds: exclude,
      targetBpm: target,
      limit: 1,
    });
    return best ? best.trackId : null;
  }

  private async loadTrack(deck: number, trackId: number, play: boolean) {
    const track = this.library.getTrack(trackId);
    if (!track) throw new Error(`Track ${trackId} is not in the library`);
    await this.client.setOne(deckGroup(deck), "volume", play ? 1 : 0);
    await this.client.load(deckGroup(deck), track.location, play);
    // Wait for Mixxx to finish loading (and analysing BPM if needed).
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      const info = await this.client.track(deckGroup(deck));
      const bpm = await this.client.getOne(deckGroup(deck), "bpm");
      if (info.loaded && info.location === track.location && (bpm ?? 0) > 0) break;
    }
    this.log(`Loaded "${track.artist} - ${track.title}" on deck ${deck}${play ? " and started it" : ""}`);
  }

  private async run() {
    const [a, b] = this.settings.decks;
    while (this.running) {
      await sleep(250);
      if (this.transitions.active || this.ramping) continue;

      const [deckA, deckB] = await Promise.all([readDeck(this.client, a), readDeck(this.client, b)]);
      const playing = [deckA, deckB].filter((d) => d.playing);
      const live = playing.sort((x, y) => y.volume - x.volume)[0];

      // Nothing playing: start the first track.
      if (!live) {
        let next = this.queue.shift();
        if (next == null && this.settings.autoSelect) {
          const seed = this.candidatePool().filter((t) => t.bpm > 0 && !this.played.includes(t.id));
          next = seed[Math.floor(Math.random() * seed.length)]?.id;
        }
        if (next == null) {
          this.log("Queue empty and nothing playing; waiting.");
          await sleep(2000);
          continue;
        }
        await this.loadTrack(a, next, true);
        await this.client.set([[deckGroup(a), "volume", 1], [deckGroup(a), "keylock", 1]]);
        this.played.push(next);
        continue;
      }

      const idle = live.deck === a ? deckB : deckA;
      if (idle.playing) continue; // a manual mix is in progress

      // Choose and preload the next track on the idle deck.
      if (this.queue.length === 0 && this.settings.autoSelect && live.key !== undefined) {
        const pick = this.pickNext({ bpm: live.fileBpm || live.bpm, key: live.key, genre: undefined });
        if (pick != null) {
          this.queue.push(pick);
          const t = this.library.getTrack(pick);
          if (t) this.log(`Picked next: "${t.artist} - ${t.title}" (${t.keyText}, ${t.bpm.toFixed(1)} BPM)`);
        }
      }
      const nextId = this.queue[0];
      if (nextId == null) continue;
      if (this.preparedFor.get(idle.deck) !== nextId || idle.track?.id !== nextId) {
        await this.loadTrack(idle.deck, nextId, false);
        this.preparedFor.set(idle.deck, nextId);
        continue;
      }

      // A loop holds the track in place; wait for it to be released.
      if (live.loop.enabled) {
        if (!this.loopNoticeFor.has(live.deck)) {
          this.loopNoticeFor.add(live.deck);
          this.log(`Deck ${live.deck} is looping; the next mix waits until the loop is turned off.`);
        }
        continue;
      }
      this.loopNoticeFor.delete(live.deck);

      // Start the mix at the right moment.
      const bpm = live.bpm || 120;
      const duration = (this.settings.bars * 4 * 60) / bpm;
      const startAt = TransitionManager.autoStartRemaining(live, duration);
      if (live.remaining > startAt + 1) continue;

      this.queue.shift();
      this.played.push(nextId);
      this.preparedFor.delete(idle.deck);
      const status = await this.transitions.start({
        from: live.deck,
        to: idle.deck,
        style: this.settings.style,
        bars: this.settings.bars,
        start: "next_beat",
        matchTempo: true,
        matchKey: this.settings.matchKey,
        cueAt: "intro",
      });
      this.log(
        `Mixing deck ${live.deck} -> deck ${idle.deck} (${status.style}, ${status.bars} bars). ${status.notes.join(" ")}`,
      );
      // Wait for the mix to finish, then settle the tempo.
      while (this.transitions.active) await sleep(200);
      const done = this.transitions.status();
      if (done?.phase !== "done") {
        this.log(`Transition ended as ${done?.phase}${done?.error ? `: ${done.error}` : ""}`);
        continue;
      }
      const now = await readDeck(this.client, idle.deck);
      this.log(`Now playing on deck ${idle.deck}: ${summarizeDeck(now).track}`);
      if (this.settings.tempo !== "hold") {
        const target = this.settings.tempo === "native" ? now.fileBpm : this.settings.tempo;
        if (target > 0 && Math.abs(target - now.bpm) > 0.3) {
          this.ramping = true;
          this.log(`Easing tempo ${now.bpm.toFixed(1)} -> ${target.toFixed(1)} BPM over ${this.settings.tempoRampSeconds}s`);
          void rampTempo(this.client, idle.deck, target, this.settings.tempoRampSeconds, () => !this.running)
            .finally(() => (this.ramping = false));
        }
      }
    }
  }

  status() {
    return {
      running: this.running,
      settings: this.settings,
      queue: this.queue.map((id) => {
        const t = this.library.getTrack(id);
        return t ? { id, track: `${t.artist} - ${t.title}`, bpm: t.bpm, key: t.keyText } : { id };
      }),
      recentEvents: this.events.slice(-15),
      playedCount: this.played.length,
    };
  }
}

// AI-generated code (Claude, an AI agent): end.

// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Builds the MCP server and its tools.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Autopilot, rampTempo } from "./autopilot.js";
import { ControlSet, MixxxClient } from "./client.js";
import { deckGroup, eqGroup, filterGroup, MAIN, numDecks, readDeck, readMixer, summarizeDeck } from "./deck.js";
import { formatTime, Library, summarizeTrack, Track } from "./library.js";
import { camelot, describeKey, planKeyShift, tempoMatch } from "./music.js";
import { analyzePair, planSet, Reference, suggestNext } from "./planner.js";
import { prepareIncoming, TransitionManager } from "./transitions.js";

export function createServer(client: MixxxClient, library: Library) {
  const transitions = new TransitionManager(client);
  const autopilot = new Autopilot(client, library, transitions);

  const server = new McpServer(
    { name: "mixxx", version: "0.1.0" },
    {
      instructions:
        "Controls the Mixxx DJ software. Typical flow: mixxx_status -> search_library / suggest_next or plan_set -> " +
        "load_track -> transition (or autopilot for hands-free sets). Decks are numbered from 1. " +
        "Transitions run inside this server on the beat; poll transition_status instead of waiting.",
    },
  );

  const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const deckSchema = z.number().int().min(1).max(8).describe("Deck number, starting at 1");

  // Mixxx writes analysis results (BPM, key) to its database only when a
  // track leaves the deck, so fill gaps from the decks' live values.
  async function liveAnalysis(): Promise<Map<number, { bpm: number; key: Track["key"] }>> {
    const live = new Map<number, { bpm: number; key: Track["key"] }>();
    const count = await numDecks(client);
    for (let d = 1; d <= count; d++) {
      const state = await readDeck(client, d);
      if (state.track?.id != null) live.set(state.track.id, { bpm: state.fileBpm, key: state.fileKey });
    }
    return live;
  }

  async function withLive(tracks: Track[]): Promise<Track[]> {
    if (!tracks.some((t) => !(t.bpm > 0) || !t.key)) return tracks;
    const live = await liveAnalysis();
    return tracks.map((t) => {
      const l = live.get(t.id);
      if (!l || (t.bpm > 0 && t.key)) return t;
      const key = t.key ?? l.key;
      return {
        ...t,
        bpm: t.bpm > 0 ? t.bpm : l.bpm,
        key,
        keyText: describeKey(key),
        camelot: key ? camelot(key).code : null,
      };
    });
  }

  async function getTrackLive(id: number): Promise<Track | null> {
    const t = library.getTrack(id);
    return t ? (await withLive([t]))[0] : null;
  }

  async function referenceFor(source: { deck?: number; track_id?: number }): Promise<{ ref: Reference; label: string }> {
    if (source.track_id != null) {
      const t = await getTrackLive(source.track_id);
      if (!t) throw new Error(`Track ${source.track_id} not found`);
      return { ref: { bpm: t.bpm, key: t.key, genre: t.genre }, label: `${t.artist} - ${t.title}` };
    }
    if (source.deck != null) {
      const d = await readDeck(client, source.deck);
      if (!d.loaded) throw new Error(`Deck ${source.deck} is empty`);
      const t = d.track?.id != null ? library.getTrack(d.track.id) : null;
      return {
        ref: { bpm: d.bpm, key: d.key, genre: t?.genre },
        label: `deck ${source.deck} (${summarizeDeck(d).track}, now ${d.bpm.toFixed(1)} BPM, ${describeKey(d.key)})`,
      };
    }
    throw new Error("Give a deck or a track_id");
  }

  async function pool(crate?: string, playlist?: string): Promise<Track[]> {
    if (crate) return withLive(library.collection("crate", crate));
    if (playlist) return withLive(library.collection("playlist", playlist));
    return withLive(library.allTracks());
  }

  async function ramp(sets: { group: string; key: string; to: number }[], seconds: number) {
    if (seconds <= 0) {
      await client.set(sets.map((s) => [s.group, s.key, s.to] as ControlSet));
      return;
    }
    const from = await client.get(sets.map((s) => [s.group, s.key]));
    const steps = Math.max(1, Math.round((seconds * 1000) / 40));
    for (let i = 1; i <= steps; i++) {
      await client.set(sets.map((s, j) => [s.group, s.key, (from[j] ?? s.to) + ((s.to - (from[j] ?? s.to)) * i) / steps]));
      await sleep(40);
    }
  }

  // ---------------------------------------------------------------- status

  server.registerTool(
    "mixxx_status",
    {
      description: "Overview of Mixxx: every deck (track, position, BPM, key, volume, sync), the mixer, any running transition and the autopilot.",
      inputSchema: {},
    },
    async () => {
      const ping = await client.ping();
      const count = await numDecks(client);
      const decks = [];
      for (let d = 1; d <= count; d++) decks.push(summarizeDeck(await readDeck(client, d)));
      return json({
        mixxx: ping.version,
        decks,
        mixer: await readMixer(client),
        transition: transitions.status(),
        autopilot: { running: autopilot.isRunning, queued: autopilot.queue.length },
      });
    },
  );

  server.registerTool(
    "get_deck",
    { description: "Detailed live state of one deck, including cue/intro/outro points and beat phase.", inputSchema: { deck: deckSchema } },
    async ({ deck }) => {
      const state = await readDeck(client, deck);
      return json({ ...summarizeDeck(state), beatDistance: state.beatDistance, secondsPerBeat: state.secondsPerBeat });
    },
  );

  // --------------------------------------------------------------- library

  server.registerTool(
    "search_library",
    {
      description: "Search the Mixxx library. All filters are optional. Key accepts names (Am, F#) or Camelot codes (8A).",
      inputSchema: {
        query: z.string().optional().describe("Words matched against artist, title, album, genre, comment and path"),
        artist: z.string().optional(),
        genre: z.string().optional(),
        bpm_min: z.number().optional(),
        bpm_max: z.number().optional(),
        key: z.string().optional(),
        min_rating: z.number().int().min(0).max(5).optional(),
        order_by: z.enum(["bpm", "artist", "title", "rating", "added", "played", "random"]).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async (args) => {
      const tracks = library.search({
        query: args.query,
        artist: args.artist,
        genre: args.genre,
        bpmMin: args.bpm_min,
        bpmMax: args.bpm_max,
        key: args.key,
        minRating: args.min_rating,
        orderBy: args.order_by,
        limit: args.limit ?? 25,
      });
      return json({ count: tracks.length, tracks: (await withLive(tracks)).map(summarizeTrack) });
    },
  );

  server.registerTool(
    "get_track",
    { description: "Full details of a library track, including its cue, hotcue, intro and outro points.", inputSchema: { track_id: z.number().int() } },
    async ({ track_id }) => {
      const t = await getTrackLive(track_id);
      if (!t) throw new Error(`Track ${track_id} not found`);
      return json({
        ...summarizeTrack(t),
        album: t.album,
        year: t.year,
        comment: t.comment,
        location: t.location,
        lastPlayedAt: t.lastPlayedAt,
        cues: library.cues(track_id).map((c) => ({ ...c, at: formatTime(c.seconds) })),
      });
    },
  );

  server.registerTool(
    "list_collections",
    { description: "List crates and playlists in the Mixxx library.", inputSchema: {} },
    async () => json({ crates: library.crates(), playlists: library.playlists() }),
  );

  server.registerTool(
    "get_collection",
    {
      description: "Tracks in a crate or playlist (by name or id).",
      inputSchema: { kind: z.enum(["crate", "playlist"]), name: z.string() },
    },
    async ({ kind, name }) => {
      const tracks = library.collection(kind, name);
      return json({ count: tracks.length, tracks: tracks.map(summarizeTrack) });
    },
  );

  // ------------------------------------------------------------- decks

  server.registerTool(
    "load_track",
    {
      description: "Load a library track (by id) or an audio file (by path) onto a deck. Refuses to replace a deck that is playing unless force is set.",
      inputSchema: {
        deck: deckSchema,
        track_id: z.number().int().optional(),
        path: z.string().optional(),
        play: z.boolean().optional(),
        force: z.boolean().optional().describe("Allow loading onto a deck that is currently playing"),
      },
    },
    async ({ deck, track_id, path, play, force }) => {
      const location = track_id != null ? library.getTrack(track_id)?.location : path;
      if (!location) throw new Error("Give a valid track_id or path");
      const state = await readDeck(client, deck);
      if (state.playing && !force) throw new Error(`Deck ${deck} is playing; pass force: true to replace it`);
      await client.load(deckGroup(deck), location, play ?? false);
      for (let i = 0; i < 50; i++) {
        await sleep(100);
        const info = await client.track(deckGroup(deck));
        if (info.loaded && info.location === location) break;
      }
      return json(summarizeDeck(await readDeck(client, deck)));
    },
  );

  server.registerTool(
    "deck_control",
    {
      description: "Transport and deck switches.",
      inputSchema: {
        deck: deckSchema,
        action: z.enum([
          "play", "pause", "toggle", "cue", "restart", "eject",
          "sync_on", "sync_off", "beatsync", "keylock_on", "keylock_off",
          "headphones_on", "headphones_off", "quantize_on", "quantize_off",
        ]),
      },
    },
    async ({ deck, action }) => {
      const g = deckGroup(deck);
      switch (action) {
        case "play": await client.setOne(g, "play", 1); break;
        case "pause": await client.setOne(g, "play", 0); break;
        case "toggle": {
          const playing = await client.getOne(g, "play");
          await client.setOne(g, "play", playing ? 0 : 1);
          break;
        }
        case "cue": await client.press(g, "cue_gotoandstop"); break;
        case "restart": await client.press(g, "start"); break;
        case "eject": await client.press(g, "eject"); break;
        case "sync_on": await client.setOne(g, "sync_enabled", 1); break;
        case "sync_off": await client.setOne(g, "sync_enabled", 0); break;
        case "beatsync": await client.press(g, "beatsync"); break;
        case "keylock_on": await client.setOne(g, "keylock", 1); break;
        case "keylock_off": await client.setOne(g, "keylock", 0); break;
        case "headphones_on": await client.setOne(g, "pfl", 1); break;
        case "headphones_off": await client.setOne(g, "pfl", 0); break;
        case "quantize_on": await client.setOne(g, "quantize", 1); break;
        case "quantize_off": await client.setOne(g, "quantize", 0); break;
      }
      await sleep(60);
      return json(summarizeDeck(await readDeck(client, deck)));
    },
  );

  server.registerTool(
    "seek",
    {
      description: "Jump within the track: to a time, a fraction, a named cue point, or a hotcue.",
      inputSchema: {
        deck: deckSchema,
        seconds: z.number().optional(),
        fraction: z.number().min(0).max(1).optional(),
        to: z.enum(["start", "cue", "intro_start", "intro_end", "outro_start", "outro_end"]).optional(),
        hotcue: z.number().int().min(1).max(36).optional(),
      },
    },
    async ({ deck, seconds, fraction, to, hotcue }) => {
      const g = deckGroup(deck);
      if (hotcue != null) {
        await client.press(g, `hotcue_${hotcue}_goto`);
      } else {
        const state = await readDeck(client, deck);
        let target: number | null = null;
        if (fraction != null) target = fraction;
        else if (seconds != null && state.duration > 0) target = seconds / state.duration;
        else if (to) {
          const map = {
            start: 0,
            cue: state.cues.mainCue,
            intro_start: state.cues.introStart,
            intro_end: state.cues.introEnd,
            outro_start: state.cues.outroStart,
            outro_end: state.cues.outroEnd,
          } as const;
          const s = map[to];
          if (s == null) throw new Error(`Deck ${deck} has no ${to} point`);
          target = state.duration > 0 ? s / state.duration : 0;
        }
        if (target == null) throw new Error("Give seconds, fraction, to or hotcue");
        await client.setOne(g, "playposition", Math.max(0, Math.min(1, target)));
      }
      await sleep(60);
      return json(summarizeDeck(await readDeck(client, deck)));
    },
  );

  server.registerTool(
    "set_tempo",
    {
      description:
        "Change a deck's tempo: to a BPM, by a percentage, or matched to another deck (handles half/double time). " +
        "over_seconds eases into it gradually. Turns sync off on this deck.",
      inputSchema: {
        deck: deckSchema,
        bpm: z.number().positive().optional(),
        percent: z.number().optional().describe("Tempo change relative to the track's original BPM, e.g. -2.5"),
        match_deck: deckSchema.optional(),
        original: z.boolean().optional().describe("Return to the track's original tempo"),
        over_seconds: z.number().min(0).max(600).optional(),
      },
    },
    async ({ deck, bpm, percent, match_deck, original, over_seconds }) => {
      const state = await readDeck(client, deck);
      if (!state.loaded || !(state.fileBpm > 0)) throw new Error(`Deck ${deck} has no track with a known BPM`);
      let target: number | undefined;
      if (bpm != null) target = bpm;
      else if (percent != null) target = state.fileBpm * (1 + percent / 100);
      else if (original) target = state.fileBpm;
      else if (match_deck != null) {
        const other = await readDeck(client, match_deck);
        const match = tempoMatch(other.bpm, state.fileBpm);
        if (!match) throw new Error(`Deck ${match_deck} has no BPM`);
        target = match.targetBpm;
      }
      if (target == null) throw new Error("Give bpm, percent, match_deck or original");
      if (over_seconds) await rampTempo(client, deck, target, over_seconds);
      else {
        await client.setOne(deckGroup(deck), "sync_enabled", 0);
        await client.setOne(deckGroup(deck), "bpm", target);
      }
      await sleep(60);
      return json(summarizeDeck(await readDeck(client, deck)));
    },
  );

  server.registerTool(
    "set_key",
    {
      description:
        "Change a deck's musical key (keylock is turned on so tempo and key are independent). " +
        "Use semitones for a manual shift, harmonic_match_deck for the smallest shift that fits harmonically with another deck, " +
        "sync_to_deck for Mixxx's own key sync, or reset for the original key.",
      inputSchema: {
        deck: deckSchema,
        semitones: z.number().min(-6).max(6).optional(),
        harmonic_match_deck: deckSchema.optional(),
        max_shift: z.number().int().min(0).max(6).optional().describe("For harmonic_match_deck, default 2"),
        sync_to_deck: z.boolean().optional(),
        reset: z.boolean().optional(),
      },
    },
    async ({ deck, semitones, harmonic_match_deck, max_shift, sync_to_deck, reset }) => {
      const g = deckGroup(deck);
      await client.setOne(g, "keylock", 1);
      let note = "";
      if (reset) await client.press(g, "reset_key");
      else if (sync_to_deck) await client.press(g, "sync_key");
      else if (semitones != null) await client.setOne(g, "pitch", semitones);
      else if (harmonic_match_deck != null) {
        const [self, other] = [await readDeck(client, deck), await readDeck(client, harmonic_match_deck)];
        const plan = planKeyShift(other.key, self.fileKey, max_shift ?? 2);
        if (!plan) throw new Error("Key unknown on one of the decks");
        await client.setOne(g, "pitch", plan.semitones);
        note = `${describeKey(self.fileKey)} shifted ${plan.semitones} -> ${describeKey(plan.resultingKey)}: ${plan.compatibility.relation} with ${describeKey(other.key)}`;
      } else throw new Error("Give semitones, harmonic_match_deck, sync_to_deck or reset");
      await sleep(60);
      return json({ ...summarizeDeck(await readDeck(client, deck)), note: note || undefined });
    },
  );

  server.registerTool(
    "mixer",
    {
      description:
        "Set channel fader, gain, EQ (0 = kill, 1 = flat, up to 4 = +12 dB), filter (0..1, 0.5 = off, lower = low-pass, higher = high-pass), " +
        "headphone cue, and the crossfader (-1 left .. 1 right). over_seconds fades smoothly.",
      inputSchema: {
        deck: deckSchema.optional(),
        volume: z.number().min(0).max(1).optional(),
        gain: z.number().min(0).max(4).optional(),
        eq_low: z.number().min(0).max(4).optional(),
        eq_mid: z.number().min(0).max(4).optional(),
        eq_high: z.number().min(0).max(4).optional(),
        filter: z.number().min(0).max(1).optional(),
        crossfader: z.number().min(-1).max(1).optional(),
        over_seconds: z.number().min(0).max(120).optional(),
      },
    },
    async (args) => {
      const sets: { group: string; key: string; to: number }[] = [];
      if (args.crossfader != null) sets.push({ group: MAIN, key: "crossfader", to: args.crossfader });
      if (args.deck != null) {
        const d = args.deck;
        if (args.volume != null) sets.push({ group: deckGroup(d), key: "volume", to: args.volume });
        if (args.gain != null) sets.push({ group: deckGroup(d), key: "pregain", to: args.gain });
        if (args.eq_low != null) sets.push({ group: eqGroup(d), key: "parameter1", to: args.eq_low });
        if (args.eq_mid != null) sets.push({ group: eqGroup(d), key: "parameter2", to: args.eq_mid });
        if (args.eq_high != null) sets.push({ group: eqGroup(d), key: "parameter3", to: args.eq_high });
        if (args.filter != null) sets.push({ group: filterGroup(d), key: "super1", to: args.filter });
      } else if (sets.length === 0) {
        throw new Error("Give a deck (for channel settings) or crossfader");
      }
      await ramp(sets, args.over_seconds ?? 0);
      return json({
        mixer: await readMixer(client),
        deck: args.deck != null ? summarizeDeck(await readDeck(client, args.deck)) : undefined,
      });
    },
  );

  server.registerTool(
    "loop",
    {
      description: "Beat loops: set a loop of N beats at the current position, turn looping off, or re-enable the last loop.",
      inputSchema: {
        deck: deckSchema,
        beats: z.number().positive().optional().describe("Loop length in beats, e.g. 4, 8, 16, 0.5"),
        action: z.enum(["set", "off", "reloop", "double", "halve"]).optional(),
      },
    },
    async ({ deck, beats, action }) => {
      const g = deckGroup(deck);
      const act = action ?? (beats != null ? "set" : "off");
      if (act === "set") {
        if (beats == null) throw new Error("beats is required");
        await client.setOne(g, "beatloop_size", beats);
        await client.press(g, "beatloop_activate");
      } else if (act === "off") {
        if (await client.getOne(g, "loop_enabled")) await client.press(g, "reloop_toggle");
      } else if (act === "reloop") {
        await client.press(g, "reloop_toggle");
      } else if (act === "double") {
        await client.press(g, "loop_double");
      } else {
        await client.press(g, "loop_halve");
      }
      await sleep(60);
      return json(summarizeDeck(await readDeck(client, deck)));
    },
  );

  server.registerTool(
    "hotcue",
    {
      description: "Set, jump to (keeps playing), or clear a hotcue.",
      inputSchema: { deck: deckSchema, number: z.number().int().min(1).max(36), action: z.enum(["set", "goto", "clear"]) },
    },
    async ({ deck, number, action }) => {
      const key = action === "set" ? `hotcue_${number}_set` : action === "goto" ? `hotcue_${number}_goto` : `hotcue_${number}_clear`;
      await client.press(deckGroup(deck), key);
      await sleep(60);
      return json(summarizeDeck(await readDeck(client, deck)));
    },
  );

  // ------------------------------------------------------------- planning

  server.registerTool(
    "analyze_transition",
    {
      description:
        "How well one track mixes into another: tempo change (with half/double time), Camelot key relation, the best key shift, " +
        "and a suggested transition style and length.",
      inputSchema: {
        from_deck: deckSchema.optional(),
        from_track_id: z.number().int().optional(),
        to_track_id: z.number().int(),
      },
    },
    async ({ from_deck, from_track_id, to_track_id }) => {
      const { ref, label } = await referenceFor({ deck: from_deck, track_id: from_track_id });
      const to = await getTrackLive(to_track_id);
      if (!to) throw new Error(`Track ${to_track_id} not found`);
      const analysis = analyzePair(ref, to, { maxKeyShift: 2 });
      const tempo = tempoMatch(ref.bpm, to.bpm);
      const bigTempoJump = tempo ? Math.abs(tempo.percent) > 6 : true;
      const keyClash = analysis.score < 0.5;
      const style = bigTempoJump ? "cut" : keyClash ? "filter" : "bass_swap";
      const bars = style === "cut" ? 0 : keyClash ? 8 : 16;
      const cues = library.cues(to_track_id);
      return json({
        from: label,
        to: `${to.artist} - ${to.title}`,
        score: analysis.score,
        details: analysis.reasons,
        tempo,
        keyShiftSemitones: analysis.keyShift,
        suggestion: {
          style,
          bars,
          why: bigTempoJump
            ? "tempo too far apart to blend smoothly; cut on the beat (or ease the tempo first with set_tempo over_seconds)"
            : keyClash
              ? "keys clash; a short filter transition hides it"
              : "compatible tempo and key; a long bass swap blends well",
          incomingIntro: cues.find((c) => c.type === "intro")?.seconds ?? null,
        },
      });
    },
  );

  server.registerTool(
    "suggest_next",
    {
      description:
        "Rank library tracks that would mix well after a deck or track, by harmonic (Camelot) compatibility, tempo, genre and rating. " +
        "Excludes tracks loaded or already played by the autopilot.",
      inputSchema: {
        deck: deckSchema.optional(),
        track_id: z.number().int().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        bpm_tolerance: z.number().min(1).max(30).optional().describe("Max tempo change in percent, default 8"),
        max_key_shift: z.number().int().min(0).max(3).optional().describe("Allow pitching the next track this many semitones, default 1"),
        target_bpm: z.number().optional().describe("Steer toward this tempo"),
        same_genre: z.boolean().optional(),
        crate: z.string().optional(),
        playlist: z.string().optional(),
      },
    },
    async (args) => {
      const { ref, label } = await referenceFor({ deck: args.deck, track_id: args.track_id });
      const exclude = new Set<number>(autopilot.played);
      if (args.track_id != null) exclude.add(args.track_id);
      for (let d = 1; d <= (await numDecks(client)); d++) {
        const info = await client.track(deckGroup(d));
        if (info.loaded && info.trackId != null) exclude.add(info.trackId);
      }
      const suggestions = suggestNext(ref, await pool(args.crate, args.playlist), {
        bpmTolerance: args.bpm_tolerance,
        maxKeyShift: args.max_key_shift,
        targetBpm: args.target_bpm,
        sameGenre: args.same_genre,
        excludeIds: exclude,
        limit: args.limit ?? 10,
      });
      return json({ after: label, suggestions });
    },
  );

  server.registerTool(
    "plan_set",
    {
      description:
        "Plan an ordered set from a seed track: each step picks the best harmonic/tempo match while ramping the BPM from start_bpm to end_bpm. " +
        "Set queue: true to hand it to the autopilot.",
      inputSchema: {
        seed_track_id: z.number().int().optional(),
        seed_deck: deckSchema.optional(),
        count: z.number().int().min(2).max(100),
        start_bpm: z.number().optional(),
        end_bpm: z.number().optional(),
        bpm_tolerance: z.number().min(1).max(30).optional(),
        max_key_shift: z.number().int().min(0).max(3).optional(),
        same_genre: z.boolean().optional(),
        crate: z.string().optional(),
        playlist: z.string().optional(),
        queue: z.boolean().optional(),
      },
    },
    async (args) => {
      let seed: Track | null = null;
      if (args.seed_track_id != null) seed = await getTrackLive(args.seed_track_id);
      else if (args.seed_deck != null) {
        const info = await client.track(deckGroup(args.seed_deck));
        if (info.trackId != null) seed = await getTrackLive(info.trackId);
      }
      if (!seed) throw new Error("Give seed_track_id or a seed_deck with a library track loaded");
      const plan = planSet(seed, await pool(args.crate, args.playlist), {
        count: args.count,
        startBpm: args.start_bpm,
        endBpm: args.end_bpm,
        bpmTolerance: args.bpm_tolerance,
        maxKeyShift: args.max_key_shift,
        sameGenre: args.same_genre,
        excludeIds: new Set(autopilot.played),
      });
      if (args.queue) {
        // If the seed is already on a deck, queue only what follows it.
        const seedLoaded = args.seed_deck != null;
        autopilot.queue = plan.slice(seedLoaded ? 1 : 0).map((p) => p.trackId);
      }
      const totalSeconds = plan.reduce((sum, p) => sum + (library.getTrack(p.trackId)?.duration ?? 0), 0);
      return json({ tracks: plan.length, approxLength: formatTime(totalSeconds), queued: !!args.queue, plan });
    },
  );

  // ---------------------------------------------------------- transitions

  server.registerTool(
    "prepare_deck",
    {
      description:
        "Get a loaded deck ready to mix in: silent, cued at its intro, tempo-locked to another deck with keylock, and key-matched. Does not start playback.",
      inputSchema: {
        deck: deckSchema,
        match_to_deck: deckSchema,
        match_tempo: z.boolean().optional(),
        match_key: z.enum(["auto", "sync", "off"]).optional(),
        cue_at: z.union([z.enum(["intro", "cue", "start"]), z.number()]).optional(),
      },
    },
    async ({ deck, match_to_deck, match_tempo, match_key, cue_at }) => {
      const notes = await prepareIncoming(client, match_to_deck, deck, {
        matchTempo: match_tempo,
        matchKey: match_key,
        cueAt: cue_at,
      });
      return json({ notes, deck: summarizeDeck(await readDeck(client, deck)) });
    },
  );

  server.registerTool(
    "transition",
    {
      description:
        "Mix from one deck to another. Prepares the incoming deck (tempo sync, keylock, key match, cue at intro), waits for the start point, " +
        "starts it on the beat, and runs the fade inside the server. Styles: bass_swap (default, 16 bars), crossfade (8), filter, cut. " +
        "start: next_beat (default), now, outro (at the outgoing outro cue), auto (timed to finish at the outro/end). Returns immediately; poll transition_status.",
      inputSchema: {
        from_deck: deckSchema,
        to_deck: deckSchema,
        style: z.enum(["bass_swap", "crossfade", "filter", "cut"]).optional(),
        bars: z.number().int().min(1).max(64).optional(),
        start: z.enum(["now", "next_beat", "outro", "auto"]).optional(),
        match_tempo: z.boolean().optional(),
        match_key: z.enum(["auto", "sync", "off"]).optional(),
        cue_at: z.union([z.enum(["intro", "cue", "start"]), z.number()]).optional(),
      },
    },
    async (args) => {
      const status = await transitions.start({
        from: args.from_deck,
        to: args.to_deck,
        style: args.style,
        bars: args.bars,
        start: args.start,
        matchTempo: args.match_tempo,
        matchKey: args.match_key,
        cueAt: args.cue_at,
      });
      return json(status);
    },
  );

  server.registerTool(
    "transition_status",
    { description: "Progress of the current or last transition, plus recent history.", inputSchema: {} },
    async () => json({ current: transitions.status(), recent: transitions.history.slice(-5) }),
  );

  server.registerTool(
    "cancel_transition",
    {
      description: "Stop the running transition: complete = jump to the end state now, revert = go back to the outgoing deck.",
      inputSchema: { mode: z.enum(["complete", "revert"]).optional() },
    },
    async ({ mode }) => json({ cancelled: transitions.cancel(mode ?? "complete") }),
  );

  // ------------------------------------------------------------- autopilot

  server.registerTool(
    "autopilot",
    {
      description:
        "Hands-free DJing on two decks. It plays the queue (see queue / plan_set), and when the queue is empty and auto_select is on it " +
        "picks compatible tracks itself. It preloads the next track, matches tempo and key, mixes at the outro, then eases the tempo back.",
      inputSchema: {
        action: z.enum(["start", "stop", "status", "configure"]),
        decks: z.tuple([deckSchema, deckSchema]).optional(),
        style: z.enum(["bass_swap", "crossfade", "filter", "cut"]).optional(),
        bars: z.number().int().min(1).max(64).optional(),
        match_key: z.enum(["auto", "sync", "off"]).optional(),
        auto_select: z.boolean().optional(),
        tempo: z.union([z.enum(["native", "hold"]), z.number()]).optional().describe("After each mix: ease back to the track's own BPM, hold the current tempo, or steer to a BPM"),
        tempo_ramp_seconds: z.number().min(0).max(300).optional(),
        bpm_tolerance: z.number().min(1).max(30).optional(),
        crate: z.string().optional(),
        playlist: z.string().optional(),
      },
    },
    async (args) => {
      const s = autopilot.settings;
      if (args.decks) s.decks = args.decks;
      if (args.style) s.style = args.style;
      if (args.bars) s.bars = args.bars;
      if (args.match_key) s.matchKey = args.match_key;
      if (args.auto_select != null) s.autoSelect = args.auto_select;
      if (args.tempo != null) s.tempo = args.tempo;
      if (args.tempo_ramp_seconds != null) s.tempoRampSeconds = args.tempo_ramp_seconds;
      if (args.bpm_tolerance) s.bpmTolerance = args.bpm_tolerance;
      if (args.crate) s.pool = { kind: "crate", name: args.crate };
      if (args.playlist) s.pool = { kind: "playlist", name: args.playlist };
      if (args.action === "start") autopilot.start();
      if (args.action === "stop") await autopilot.stop();
      return json(autopilot.status());
    },
  );

  server.registerTool(
    "queue",
    {
      description: "The autopilot's upcoming tracks: show, replace (set), append (add), insert next, or clear.",
      inputSchema: {
        action: z.enum(["show", "set", "add", "next", "clear"]),
        track_ids: z.array(z.number().int()).optional(),
      },
    },
    async ({ action, track_ids }) => {
      const ids = (track_ids ?? []).filter((id) => {
        if (!library.getTrack(id)) throw new Error(`Track ${id} not found`);
        return true;
      });
      if (action === "set") autopilot.queue = ids;
      if (action === "add") autopilot.queue.push(...ids);
      if (action === "next") autopilot.queue.unshift(...ids);
      if (action === "clear") autopilot.queue = [];
      return json(autopilot.status().queue);
    },
  );

  // ------------------------------------------------------------ raw access

  server.registerTool(
    "get_control",
    {
      description: "Read raw Mixxx controls, e.g. [[\"[Channel1]\", \"rate\"]]. See the Mixxx controls reference.",
      inputSchema: { controls: z.array(z.tuple([z.string(), z.string()])).min(1) },
    },
    async ({ controls }) => {
      const values = await client.get(controls);
      return json(controls.map(([group, key], i) => ({ group, key, value: values[i] })));
    },
  );

  server.registerTool(
    "set_control",
    {
      description: "Write raw Mixxx controls, e.g. [[\"[Channel1]\", \"beatloop_8_toggle\", 1]]. For buttons, send 1 then 0.",
      inputSchema: { controls: z.array(z.tuple([z.string(), z.string(), z.number()])).min(1) },
    },
    async ({ controls }) => json(await client.set(controls)),
  );

  server.registerTool(
    "list_controls",
    {
      description: "List every control Mixxx exposes, optionally for one group like [Channel1] or [Master].",
      inputSchema: { group: z.string().optional() },
    },
    async ({ group }) => {
      const controls = await client.list(group);
      return json({ count: controls.length, controls: controls.map(([g, k]) => `${g},${k}`).sort() });
    },
  );

  return { server, transitions, autopilot };
}

// AI-generated code (Claude, an AI agent): end.

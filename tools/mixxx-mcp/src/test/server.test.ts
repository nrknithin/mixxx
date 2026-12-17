// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// End-to-end: MCP client -> our MCP server -> fake Mixxx + test library.

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MixxxClient } from "../client.js";
import { Library } from "../library.js";
import { createServer } from "../server.js";
import { FakeMixxx } from "./fake-mixxx.js";
import { makeLibrary, TRACKS } from "./fixtures.js";

let fake: FakeMixxx;
let mcp: Client;
let mixxx: MixxxClient;
let ctx: ReturnType<typeof createServer>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(name: string, args: Record<string, unknown> = {}) {
  const result: any = await mcp.callTool({ name, arguments: args });
  const text = result.content?.[0]?.text ?? "";
  if (result.isError) throw new Error(text);
  return JSON.parse(text);
}

before(async () => {
  fake = new FakeMixxx(4);
  for (const t of TRACKS) fake.tracks.set(t.location, t);
  const port = await fake.start();
  mixxx = new MixxxClient({ port });
  ctx = createServer(mixxx, new Library(makeLibrary()));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await ctx.server.connect(serverSide);
  mcp = new Client({ name: "test", version: "1" });
  await mcp.connect(clientSide);
});

after(async () => {
  await ctx.autopilot.stop();
  await mcp.close();
  mixxx.close();
  await fake.stop();
});

test("lists the expected tools", async () => {
  const { tools } = await mcp.listTools();
  const names = tools.map((t) => t.name);
  for (const n of ["mixxx_status", "search_library", "load_track", "transition", "plan_set", "autopilot", "set_key", "set_tempo"]) {
    assert.ok(names.includes(n), n);
  }
});

test("library search filters by bpm, key and text", async () => {
  const byBpm = await call("search_library", { bpm_min: 123, bpm_max: 125, order_by: "bpm" });
  assert.deepEqual(byBpm.tracks.map((t: any) => t.title), ["Delta", "Alpha", "Foxtrot", "Bravo"]);
  const byKey = await call("search_library", { key: "8A" });
  assert.deepEqual(byKey.tracks.map((t: any) => t.title).sort(), ["Alpha", "Echo", "Golf"]);
  const byText = await call("search_library", { query: "fox" });
  assert.equal(byText.tracks[0].title, "Foxtrot");
  const crate = await call("get_collection", { kind: "crate", name: "Warmup" });
  assert.equal(crate.count, 3);
  const track = await call("get_track", { track_id: 4 });
  assert.deepEqual(track.cues.map((c: any) => [c.type, c.at]), [["hotcue", "1:00"], ["outro", "3:00"]]);
});

test("suggest_next ranks harmonic, tempo-compatible tracks first", async () => {
  const result = await call("suggest_next", { track_id: 1, limit: 10, max_key_shift: 1 });
  const titles = result.suggestions.map((s: any) => s.track.title);
  assert.ok(!titles.includes("Echo"), "140 BPM is outside the tempo tolerance");
  assert.ok(titles.indexOf("Foxtrot") < titles.indexOf("Charlie"));
  assert.ok(titles.indexOf("Delta") < titles.indexOf("Charlie"));
  const fox = result.suggestions.find((s: any) => s.track.title === "Foxtrot");
  assert.equal(fox.keyShift, -1);
  const golf = result.suggestions.find((s: any) => s.track.title === "Golf");
  assert.match(golf.tempo, /double-time/);
});

test("plan_set builds an ordered set and can queue it", async () => {
  const plan = await call("plan_set", { seed_track_id: 1, count: 4, queue: true });
  assert.equal(plan.plan.length, 4);
  assert.equal(plan.plan[0].track.title, "Alpha");
  assert.equal(new Set(plan.plan.map((p: any) => p.trackId)).size, 4);
  assert.equal(ctx.autopilot.queue.length, 4);
  await call("queue", { action: "clear" });
});

test("load, tempo, key and mixer tools drive Mixxx controls", async () => {
  await call("load_track", { deck: 3, track_id: 3 });
  let deck = await call("set_tempo", { deck: 3, bpm: 124 });
  assert.equal(deck.bpm, 124);
  deck = await call("set_tempo", { deck: 3, percent: 2 });
  assert.equal(deck.bpm, 128.52);
  deck = await call("set_key", { deck: 3, semitones: 3 });
  assert.equal(deck.key, "Ebm (2A)");
  assert.equal(deck.keylock, true);
  const mixed = await call("mixer", { deck: 3, eq_low: 0, filter: 0.3, volume: 0.5 });
  assert.equal(mixed.deck.eq.low, 0);
  assert.equal(mixed.deck.filter, 0.3);
  assert.equal(mixed.deck.volume, 0.5);
  await assert.rejects(call("load_track", { deck: 3, track_id: 4, play: false }).then(() => call("deck_control", { deck: 3, action: "play" })).then(() => call("load_track", { deck: 3, track_id: 5 })), /playing/);
  await call("deck_control", { deck: 3, action: "pause" });
  await call("deck_control", { deck: 3, action: "eject" });
});

test("transition mixes deck 1 into deck 2 with tempo and key matching", async () => {
  await call("load_track", { deck: 1, track_id: 4, play: true }); // Delta, C major 8B @123
  await call("load_track", { deck: 2, track_id: 6 }); // Foxtrot, Bbm 3A @124
  const analysis = await call("analyze_transition", { from_deck: 1, to_track_id: 6 });
  assert.ok(analysis.tempo);

  const started = await call("transition", { from_deck: 1, to_deck: 2, style: "crossfade", bars: 1, start: "now" });
  assert.equal(started.phase === "waiting" || started.phase === "mixing", true);
  assert.ok(started.notes.some((n: string) => n.includes("Tempo locked")));
  // Bbm against C major: shifting -1 gives Am, the relative minor of C.
  assert.equal(fake.get("[Channel2]", "pitch"), -1);
  assert.equal(fake.get("[Channel2]", "keylock"), 1);

  let status;
  for (let i = 0; i < 100; i++) {
    status = (await call("transition_status")).current;
    if (status.phase === "done") break;
    await sleep(100);
  }
  assert.equal(status.phase, "done");
  assert.equal(fake.get("[Channel2]", "volume"), 1);
  assert.equal(fake.get("[Channel2]", "play"), 1);
  assert.equal(fake.get("[Channel1]", "play"), 0);
  assert.equal(fake.get("[Channel1]", "sync_enabled"), 0);
  // Tempo followed deck 1 while synced.
  assert.equal(fake.get("[Channel2]", "bpm"), 123);
  await call("deck_control", { deck: 2, action: "pause" });
});

test("autopilot plays the queue and mixes on its own", async () => {
  await call("autopilot", { action: "configure", style: "crossfade", bars: 1, tempo: "hold", auto_select: false });
  await call("queue", { action: "set", track_ids: [1, 2] }); // two 8-second tracks
  await call("autopilot", { action: "start" });
  let events: string[] = [];
  for (let i = 0; i < 150; i++) {
    const s = await call("autopilot", { action: "status" });
    events = s.recentEvents.map((e: any) => e.message);
    if (events.some((m) => m.startsWith("Now playing"))) break;
    await sleep(100);
  }
  assert.ok(events.some((m) => m.includes('Loaded "Artist A - Alpha" on deck 1 and started it')), events.join("\n"));
  assert.ok(events.some((m) => m.startsWith("Mixing deck 1 -> deck 2")), events.join("\n"));
  assert.ok(events.some((m) => m.startsWith("Now playing on deck 2: Artist B - Bravo")), events.join("\n"));
  await call("autopilot", { action: "stop" });
});

// AI-generated code (Claude, an AI agent): end.

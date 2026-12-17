// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// A tiny simulation of the Mixxx RemoteControlServer for tests: it speaks
// the same protocol and moves playing decks forward in time.

import net from "node:net";

export interface FakeTrack {
  location: string;
  id: number;
  artist: string;
  title: string;
  duration: number;
  bpm: number;
  keyId: number;
  outroStartSeconds?: number;
  introStartSeconds?: number;
}

export class FakeMixxx {
  controls = new Map<string, number>();
  tracks = new Map<string, FakeTrack>(); // by location
  loaded = new Map<string, FakeTrack>(); // group -> track
  log: string[] = [];
  private server = net.createServer((socket) => this.onSocket(socket));
  private ticker: NodeJS.Timeout | null = null;
  private lastTick = Date.now();
  port = 0;

  constructor(readonly decks = 4) {
    for (let d = 1; d <= decks; d++) {
      const g = `[Channel${d}]`;
      for (const [k, v] of Object.entries({
        track_loaded: 0, play: 0, playposition: 0, duration: 0, track_samples: 0, track_samplerate: 0,
        bpm: 0, file_bpm: 0, rate: 0, rateRange: 0.08, keylock: 0, key: 0, file_key: 0, pitch: 0,
        sync_enabled: 0, sync_leader: 0, volume: 1, pregain: 1, pfl: 0, orientation: d % 2 ? 0 : 2,
        loop_enabled: 0, beatloop_size: 4, beat_distance: 0, end_of_track: 0, quantize: 0,
        intro_start_position: -1, intro_end_position: -1, outro_start_position: -1, outro_end_position: -1,
        cue_point: 0, sync_key: 0, reset_key: 0, eject: 0, cue_gotoandstop: 0, beatsync: 0,
      })) this.controls.set(`${g},${k}`, v);
      for (const p of ["parameter1", "parameter2", "parameter3"]) this.controls.set(`[EqualizerRack1_${g}_Effect1],${p}`, 1);
      this.controls.set(`[QuickEffectRack1_${g}],super1`, 0.5);
    }
    this.controls.set("[Master],crossfader", 0);
    this.controls.set("[Master],gain", 1);
    this.controls.set("[Master],headMix", 0);
    this.controls.set("[App],num_decks", decks);
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as net.AddressInfo).port;
    this.lastTick = Date.now();
    this.ticker = setInterval(() => this.tick(), 10);
    return this.port;
  }

  async stop() {
    if (this.ticker) clearInterval(this.ticker);
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  get(group: string, key: string) {
    return this.controls.get(`${group},${key}`);
  }

  private tick() {
    const now = Date.now();
    const dt = (now - this.lastTick) / 1000;
    this.lastTick = now;
    const leader = [...this.loaded.keys()].find(
      (g) => this.get(g, "sync_enabled") && this.get(g, "play"),
    );
    for (const [group, track] of this.loaded) {
      // Sync: follow the leader's tempo.
      if (leader && leader !== group && this.get(group, "sync_enabled")) {
        this.controls.set(`${group},bpm`, this.get(leader, "bpm")!);
      }
      if (!this.get(group, "play")) continue;
      const bpm = this.get(group, "bpm")!;
      const speed = bpm / track.bpm;
      const pos = this.get(group, "playposition")! + (dt * speed) / track.duration;
      if (pos >= 1) {
        this.controls.set(`${group},playposition`, 1);
        this.controls.set(`${group},play`, 0);
        this.controls.set(`${group},end_of_track`, 1);
        continue;
      }
      this.controls.set(`${group},playposition`, pos);
      const beats = (pos * track.duration * track.bpm) / 60;
      this.controls.set(`${group},beat_distance`, beats % 1);
      this.updateKey(group);
    }
  }

  private updateKey(group: string) {
    const fileKey = this.get(group, "file_key")!;
    if (!fileKey) return;
    const pitch = Math.round(this.get(group, "pitch")!);
    const minor = fileKey > 12;
    const pc = (((fileKey - (minor ? 13 : 1) + pitch) % 12) + 12) % 12;
    this.controls.set(`${group},key`, (minor ? 13 : 1) + pc);
  }

  private onSocket(socket: net.Socket) {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let i: number;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        const req = JSON.parse(line);
        const res = { ...this.handle(req), id: req.id };
        socket.write(JSON.stringify(res) + "\n");
      }
    });
    socket.on("error", () => {});
  }

  private handle(req: any): any {
    switch (req.cmd) {
      case "ping":
        return { ok: true, version: "fake", numDecks: this.decks };
      case "get":
        return { ok: true, values: req.controls.map(([g, k]: string[]) => this.controls.get(`${g},${k}`) ?? null) };
      case "set": {
        let applied = 0;
        const rejected: string[][] = [];
        for (const [g, k, v] of req.controls) {
          const name = `${g},${k}`;
          if (!this.controls.has(name)) {
            rejected.push([g, k]);
            continue;
          }
          this.controls.set(name, v);
          applied++;
          this.log.push(`${name}=${v}`);
          if (k === "pitch") this.updateKey(g);
          if (k === "eject" && v) {
            this.loaded.delete(g);
            this.controls.set(`${g},track_loaded`, 0);
          }
        }
        return { ok: true, applied, ...(rejected.length ? { rejected } : {}) };
      }
      case "load": {
        const track = this.tracks.get(req.location);
        if (!track) return { ok: false, error: "no such file" };
        const g = req.group;
        this.loaded.set(g, track);
        const sr = 44100;
        const set = (k: string, v: number) => this.controls.set(`${g},${k}`, v);
        set("track_loaded", 1);
        set("duration", track.duration);
        set("track_samplerate", sr);
        set("track_samples", track.duration * sr * 2);
        set("file_bpm", track.bpm);
        set("bpm", track.bpm);
        set("file_key", track.keyId);
        set("key", track.keyId);
        set("pitch", 0);
        set("playposition", 0);
        set("end_of_track", 0);
        set("sync_enabled", 0);
        set("intro_start_position", track.introStartSeconds != null ? track.introStartSeconds * sr * 2 : -1);
        set("outro_start_position", track.outroStartSeconds != null ? track.outroStartSeconds * sr * 2 : -1);
        set("play", req.play ? 1 : 0);
        return { ok: true };
      }
      case "track": {
        const t = this.loaded.get(req.group);
        return t
          ? { ok: true, loaded: true, trackId: t.id, artist: t.artist, title: t.title, location: t.location, bpm: t.bpm, duration: t.duration }
          : { ok: true, loaded: false };
      }
      case "list":
        return { ok: true, controls: [...this.controls.keys()].map((k) => k.split(",")).filter(([g]) => !req.group || g === req.group) };
      default:
        return { ok: false, error: `unknown cmd: ${req.cmd}` };
    }
  }
}

// AI-generated code (Claude, an AI agent): end.

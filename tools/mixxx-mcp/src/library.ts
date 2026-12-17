// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Read-only access to the Mixxx library database (mixxxdb.sqlite).

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { camelot, describeKey, Key, keyFromMixxx, parseKey } from "./music.js";

export interface TrackCue {
  type: "main" | "hotcue" | "loop" | "intro" | "outro";
  hotcue: number | null; // 1-based hotcue number
  seconds: number;
  lengthSeconds: number;
  label: string;
}

export interface Track {
  id: number;
  artist: string;
  title: string;
  album: string;
  genre: string;
  year: string;
  comment: string;
  duration: number; // seconds
  bpm: number;
  key: Key | null;
  keyText: string; // e.g. "Am (8A)"
  camelot: string | null;
  rating: number;
  timesPlayed: number;
  lastPlayedAt: string | null;
  location: string;
  sampleRate: number;
}

export function defaultDatabasePath(): string {
  if (process.env.MIXXX_DB) return process.env.MIXXX_DB;
  const home = os.homedir();
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return path.join(localAppData, "Mixxx", "mixxxdb.sqlite");
  }
  if (process.platform === "darwin") {
    const sandboxed = path.join(
      home,
      "Library/Containers/org.mixxx.mixxx/Data/Library/Application Support/Mixxx/mixxxdb.sqlite",
    );
    if (fs.existsSync(sandboxed)) return sandboxed;
    return path.join(home, "Library/Application Support/Mixxx/mixxxdb.sqlite");
  }
  return path.join(home, ".mixxx", "mixxxdb.sqlite");
}

const TRACK_COLUMNS = `
  l.id, l.artist, l.title, l.album, l.genre, l.year, l.comment, l.duration,
  l.bpm, l.key, l.key_id, l.rating, l.timesplayed, l.last_played_at,
  l.samplerate, tl.location AS path`;

const CUE_TYPES: Record<number, TrackCue["type"]> = { 1: "hotcue", 2: "main", 4: "loop", 6: "intro", 7: "outro" };

export interface SearchOptions {
  query?: string;
  artist?: string;
  genre?: string;
  bpmMin?: number;
  bpmMax?: number;
  /** Key name or Camelot code, e.g. "Am" or "8A". */
  key?: string;
  minRating?: number;
  limit?: number;
  orderBy?: "bpm" | "artist" | "title" | "rating" | "added" | "played" | "random";
  excludeIds?: number[];
}

export class Library {
  private db: DatabaseSync | null = null;
  readonly path: string;

  constructor(dbPath = defaultDatabasePath()) {
    this.path = dbPath;
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    if (!fs.existsSync(this.path)) {
      throw new Error(
        `Mixxx library not found at ${this.path}. Start Mixxx once and add your music folder, ` +
          "or set MIXXX_DB to the path of mixxxdb.sqlite.",
      );
    }
    this.db = new DatabaseSync(this.path, { readOnly: true });
    return this.db;
  }

  private rowToTrack(row: any): Track {
    const key = keyFromMixxx(row.key_id) ?? parseKey(row.key);
    return {
      id: Number(row.id),
      artist: row.artist ?? "",
      title: row.title ?? "",
      album: row.album ?? "",
      genre: row.genre ?? "",
      year: row.year ?? "",
      comment: row.comment ?? "",
      duration: Number(row.duration ?? 0),
      bpm: Number(row.bpm ?? 0),
      key,
      keyText: describeKey(key),
      camelot: key ? camelot(key).code : null,
      rating: Number(row.rating ?? 0),
      timesPlayed: Number(row.timesplayed ?? 0),
      lastPlayedAt: row.last_played_at ?? null,
      location: row.path ?? "",
      sampleRate: Number(row.samplerate ?? 0),
    };
  }

  /** All tracks that are in the library and not deleted. */
  allTracks(): Track[] {
    const rows = this.open()
      .prepare(
        `SELECT ${TRACK_COLUMNS} FROM library l
         JOIN track_locations tl ON tl.id = l.location
         WHERE COALESCE(l.mixxx_deleted, 0) = 0 AND COALESCE(tl.fs_deleted, 0) = 0`,
      )
      .all();
    return rows.map((row) => this.rowToTrack(row));
  }

  getTrack(id: number): Track | null {
    const row = this.open()
      .prepare(
        `SELECT ${TRACK_COLUMNS} FROM library l
         JOIN track_locations tl ON tl.id = l.location WHERE l.id = ?`,
      )
      .get(id);
    return row ? this.rowToTrack(row) : null;
  }

  findByLocation(location: string): Track | null {
    const row = this.open()
      .prepare(
        `SELECT ${TRACK_COLUMNS} FROM library l
         JOIN track_locations tl ON tl.id = l.location WHERE tl.location = ?`,
      )
      .get(location);
    return row ? this.rowToTrack(row) : null;
  }

  search(options: SearchOptions): Track[] {
    const where: string[] = ["COALESCE(l.mixxx_deleted, 0) = 0", "COALESCE(tl.fs_deleted, 0) = 0"];
    const params: (string | number)[] = [];
    if (options.query) {
      for (const word of options.query.split(/\s+/).filter(Boolean)) {
        where.push(
          "(l.artist LIKE ? OR l.title LIKE ? OR l.album LIKE ? OR l.genre LIKE ? OR l.comment LIKE ? OR tl.location LIKE ?)",
        );
        const like = `%${word}%`;
        params.push(like, like, like, like, like, like);
      }
    }
    if (options.artist) {
      where.push("l.artist LIKE ?");
      params.push(`%${options.artist}%`);
    }
    if (options.genre) {
      where.push("l.genre LIKE ?");
      params.push(`%${options.genre}%`);
    }
    if (options.bpmMin != null) {
      where.push("l.bpm >= ?");
      params.push(options.bpmMin);
    }
    if (options.bpmMax != null) {
      where.push("l.bpm <= ?");
      params.push(options.bpmMax);
    }
    if (options.minRating != null) {
      where.push("l.rating >= ?");
      params.push(options.minRating);
    }
    if (options.excludeIds?.length) {
      where.push(`l.id NOT IN (${options.excludeIds.map(() => "?").join(",")})`);
      params.push(...options.excludeIds);
    }
    const order: Record<string, string> = {
      bpm: "l.bpm ASC",
      artist: "l.artist COLLATE NOCASE ASC, l.title COLLATE NOCASE ASC",
      title: "l.title COLLATE NOCASE ASC",
      rating: "l.rating DESC",
      added: "l.datetime_added DESC",
      played: "l.timesplayed DESC",
      random: "RANDOM()",
    };
    const rows = this.open()
      .prepare(
        `SELECT ${TRACK_COLUMNS} FROM library l
         JOIN track_locations tl ON tl.id = l.location
         WHERE ${where.join(" AND ")}
         ORDER BY ${order[options.orderBy ?? "artist"]}`,
      )
      .all(...params);
    let tracks = rows.map((row) => this.rowToTrack(row));
    if (options.key) {
      const wanted = parseKey(options.key);
      if (wanted) {
        const code = camelot(wanted).code;
        tracks = tracks.filter((t) => t.camelot === code);
      }
    }
    return tracks.slice(0, options.limit ?? 25);
  }

  cues(trackId: number): TrackCue[] {
    const track = this.getTrack(trackId);
    const sampleRate = track?.sampleRate || 44100;
    const rows = this.open()
      .prepare(`SELECT type, position, length, hotcue, label FROM cues WHERE track_id = ? ORDER BY position`)
      .all(trackId) as any[];
    const cues: TrackCue[] = [];
    for (const row of rows) {
      const type = CUE_TYPES[Number(row.type)];
      if (!type) continue;
      const position = Number(row.position);
      cues.push({
        type,
        hotcue: Number(row.hotcue) >= 0 ? Number(row.hotcue) + 1 : null,
        // Cue positions are stored as frame numbers.
        seconds: position >= 0 ? position / sampleRate : -1,
        lengthSeconds: Number(row.length) / sampleRate,
        label: row.label ?? "",
      });
    }
    return cues;
  }

  crates(): { id: number; name: string; count: number }[] {
    return (this.open()
      .prepare(
        `SELECT c.id, c.name, COUNT(ct.track_id) AS count FROM crates c
         LEFT JOIN crate_tracks ct ON ct.crate_id = c.id GROUP BY c.id ORDER BY c.name`,
      )
      .all() as any[]).map((r) => ({ id: Number(r.id), name: r.name, count: Number(r.count) }));
  }

  playlists(): { id: number; name: string; count: number }[] {
    return (this.open()
      .prepare(
        `SELECT p.id, p.name, COUNT(pt.track_id) AS count FROM Playlists p
         LEFT JOIN PlaylistTracks pt ON pt.playlist_id = p.id
         WHERE p.hidden = 0 GROUP BY p.id ORDER BY p.position`,
      )
      .all() as any[]).map((r) => ({ id: Number(r.id), name: r.name, count: Number(r.count) }));
  }

  /** Tracks in a crate or playlist, by name or id. */
  collection(kind: "crate" | "playlist", nameOrId: string | number): Track[] {
    const db = this.open();
    const byId = typeof nameOrId === "number" || /^\d+$/.test(String(nameOrId));
    if (kind === "crate") {
      const crate = db
        .prepare(byId ? "SELECT id FROM crates WHERE id = ?" : "SELECT id FROM crates WHERE name LIKE ?")
        .get(byId ? Number(nameOrId) : String(nameOrId)) as any;
      if (!crate) return [];
      const ids = (db.prepare("SELECT track_id FROM crate_tracks WHERE crate_id = ?").all(crate.id) as any[]).map(
        (r) => Number(r.track_id),
      );
      return ids.map((id) => this.getTrack(id)).filter((t): t is Track => t !== null);
    }
    const playlist = db
      .prepare(byId ? "SELECT id FROM Playlists WHERE id = ?" : "SELECT id FROM Playlists WHERE name LIKE ?")
      .get(byId ? Number(nameOrId) : String(nameOrId)) as any;
    if (!playlist) return [];
    const ids = (
      db.prepare("SELECT track_id FROM PlaylistTracks WHERE playlist_id = ? ORDER BY position").all(playlist.id) as any[]
    ).map((r) => Number(r.track_id));
    return ids.map((id) => this.getTrack(id)).filter((t): t is Track => t !== null);
  }

  close() {
    this.db?.close();
    this.db = null;
  }
}

export function summarizeTrack(t: Track) {
  return {
    id: t.id,
    artist: t.artist,
    title: t.title,
    genre: t.genre || undefined,
    bpm: t.bpm ? Math.round(t.bpm * 100) / 100 : null,
    key: t.keyText,
    duration: formatTime(t.duration),
    rating: t.rating || undefined,
    timesPlayed: t.timesPlayed || undefined,
  };
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "?";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// AI-generated code (Claude, an AI agent): end.

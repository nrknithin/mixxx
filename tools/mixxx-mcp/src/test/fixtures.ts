// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Builds a small Mixxx-shaped library database for tests.

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeTrack } from "./fake-mixxx.js";

export const TRACKS: (FakeTrack & { genre: string; rating: number })[] = [
  { id: 1, artist: "Artist A", title: "Alpha", duration: 8, bpm: 124, keyId: 22, genre: "House", rating: 4, location: "/music/alpha.mp3", introStartSeconds: 0.5 }, // Am  8A
  { id: 2, artist: "Artist B", title: "Bravo", duration: 8, bpm: 125, keyId: 17, genre: "House", rating: 3, location: "/music/bravo.mp3" }, // Em  9A
  { id: 3, artist: "Artist C", title: "Charlie", duration: 200, bpm: 126, keyId: 13, genre: "Techno", rating: 2, location: "/music/charlie.mp3" }, // Cm 5A
  { id: 4, artist: "Artist D", title: "Delta", duration: 200, bpm: 123, keyId: 1, genre: "House", rating: 5, location: "/music/delta.mp3" }, // C 8B
  { id: 5, artist: "Artist E", title: "Echo", duration: 200, bpm: 140, keyId: 22, genre: "Trance", rating: 3, location: "/music/echo.mp3" }, // Am, too fast
  { id: 6, artist: "Artist F", title: "Foxtrot", duration: 200, bpm: 124, keyId: 23, genre: "House", rating: 3, location: "/music/foxtrot.mp3" }, // Bbm 3A
  { id: 7, artist: "Artist G", title: "Golf", duration: 200, bpm: 63, keyId: 22, genre: "Dub", rating: 3, location: "/music/golf.mp3" }, // half time
];

export function makeLibrary(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixxx-mcp-test-"));
  const file = path.join(dir, "mixxxdb.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE track_locations (id INTEGER PRIMARY KEY, location TEXT UNIQUE, filename TEXT, directory TEXT,
      filesize INTEGER, fs_deleted INTEGER, needs_verification INTEGER);
    CREATE TABLE library (id INTEGER PRIMARY KEY, artist TEXT, title TEXT, album TEXT, year TEXT, genre TEXT,
      tracknumber TEXT, location INTEGER, comment TEXT, url TEXT, duration FLOAT, bitrate INTEGER, samplerate INTEGER,
      cuepoint INTEGER, bpm FLOAT, channels INTEGER, datetime_added DEFAULT CURRENT_TIMESTAMP, mixxx_deleted INTEGER,
      played INTEGER, timesplayed INTEGER DEFAULT 0, rating INTEGER DEFAULT 0, key TEXT DEFAULT '', key_id INTEGER DEFAULT 0,
      last_played_at DATETIME DEFAULT NULL);
    CREATE TABLE cues (id INTEGER PRIMARY KEY, track_id INTEGER, type INTEGER, position INTEGER, length INTEGER,
      hotcue INTEGER, label TEXT);
    CREATE TABLE crates (id INTEGER PRIMARY KEY, name TEXT UNIQUE, count INTEGER, show INTEGER, locked INTEGER, autodj_source INTEGER);
    CREATE TABLE crate_tracks (crate_id INTEGER, track_id INTEGER);
    CREATE TABLE Playlists (id INTEGER PRIMARY KEY, name TEXT, position INTEGER, hidden INTEGER DEFAULT 0,
      date_created datetime, date_modified datetime);
    CREATE TABLE PlaylistTracks (id INTEGER PRIMARY KEY, playlist_id INTEGER, track_id INTEGER, position INTEGER);
  `);
  for (const t of TRACKS) {
    db.prepare("INSERT INTO track_locations (id, location, fs_deleted) VALUES (?, ?, 0)").run(t.id, t.location);
    db.prepare(
      `INSERT INTO library (id, artist, title, album, genre, location, duration, samplerate, bpm, key, key_id, rating, mixxx_deleted)
       VALUES (?, ?, ?, '', ?, ?, ?, 44100, ?, '', ?, ?, 0)`,
    ).run(t.id, t.artist, t.title, t.genre, t.id, t.duration, t.bpm, t.keyId, t.rating);
  }
  // Intro cue for Alpha at 0.5 s, outro for Delta at 180 s (positions are frames).
  db.prepare("INSERT INTO cues (track_id, type, position, length, hotcue, label) VALUES (1, 6, ?, 0, -1, '')").run(0.5 * 44100);
  db.prepare("INSERT INTO cues (track_id, type, position, length, hotcue, label) VALUES (4, 7, ?, 0, -1, '')").run(180 * 44100);
  db.prepare("INSERT INTO cues (track_id, type, position, length, hotcue, label) VALUES (4, 1, ?, 0, 0, 'drop')").run(60 * 44100);
  db.exec(`INSERT INTO crates (id, name) VALUES (1, 'Warmup');
           INSERT INTO crate_tracks VALUES (1, 1), (1, 2), (1, 4);
           INSERT INTO Playlists (id, name, position) VALUES (1, 'Peak', 1);
           INSERT INTO PlaylistTracks (playlist_id, track_id, position) VALUES (1, 3, 1), (1, 5, 2);`);
  db.close();
  return file;
}

// AI-generated code (Claude, an AI agent): end.

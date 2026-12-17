// AI-generated code (Claude, an AI agent): start. Review before use or submission.
import test from "node:test";
import assert from "node:assert/strict";
import {
  camelot,
  harmonicCompatibility,
  keyFromCamelot,
  keyFromMixxx,
  keyName,
  parseKey,
  planKeyShift,
  tempoMatch,
} from "../music.js";

// Standard Camelot wheel.
const WHEEL: Record<string, string> = {
  C: "8B", G: "9B", D: "10B", A: "11B", E: "12B", B: "1B", "F#": "2B", Db: "3B", Ab: "4B", Eb: "5B", Bb: "6B", F: "7B",
  Am: "8A", Em: "9A", Bm: "10A", "F#m": "11A", "C#m": "12A", "G#m": "1A", Ebm: "2A", Bbm: "3A", Fm: "4A", Cm: "5A", Gm: "6A", Dm: "7A",
};

test("camelot codes match the standard wheel for all 24 keys", () => {
  for (const [name, code] of Object.entries(WHEEL)) {
    const key = parseKey(name);
    assert.ok(key, name);
    assert.equal(camelot(key).code, code, name);
    assert.deepEqual(keyFromCamelot(code), key, code);
  }
});

test("Mixxx key numbers map to the right keys", () => {
  assert.equal(keyName(keyFromMixxx(1)), "C");
  assert.equal(keyName(keyFromMixxx(12)), "B");
  assert.equal(keyName(keyFromMixxx(13)), "Cm");
  assert.equal(keyName(keyFromMixxx(22)), "Am");
  assert.equal(keyFromMixxx(0), null);
});

test("harmonic compatibility follows the wheel", () => {
  const am = parseKey("Am");
  assert.equal(harmonicCompatibility(am, parseKey("Am")).score, 1);
  assert.equal(harmonicCompatibility(am, parseKey("Em")).score, 0.9); // 9A
  assert.equal(harmonicCompatibility(am, parseKey("Dm")).score, 0.9); // 7A
  assert.equal(harmonicCompatibility(am, parseKey("C")).score, 0.9); // 8B relative
  assert.ok(harmonicCompatibility(am, parseKey("Cm")).score < 0.5); // 5A
});

test("key shift finds the smallest helpful shift", () => {
  const plan = planKeyShift(parseKey("Am"), parseKey("Bbm"));
  assert.equal(plan?.semitones, -1);
  assert.equal(keyName(plan!.resultingKey), "Am");
  assert.equal(planKeyShift(parseKey("Am"), parseKey("Em"))?.semitones, 0);
});

test("tempo match handles half and double time", () => {
  assert.equal(tempoMatch(124, 124)?.percent, 0);
  const half = tempoMatch(128, 64)!;
  assert.equal(half.alignment, "double");
  assert.equal(Math.round(half.percent), 0);
  const up = tempoMatch(126, 124)!;
  assert.ok(Math.abs(up.percent - 1.6129) < 0.01);
});

// AI-generated code (Claude, an AI agent): end.

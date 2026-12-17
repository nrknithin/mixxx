<!-- AI-generated text (Claude, an AI agent): start -->

> **Disclaimer:** this document was written by an AI agent (Claude) and must be
> reviewed by a human before it is relied on or submitted anywhere.

# mixxx-mcp: let Claude DJ with Mixxx

This folder holds an [MCP](https://modelcontextprotocol.io) server that lets
Claude run a DJ set in Mixxx. Claude can search your library, plan a set,
match tempo and key, time the transitions and mix on the beat. There is also an
autopilot that keeps a set going hands-free.

It has two parts:

1. **A control server inside Mixxx** (`src/remote/remotecontrolserver.*` in this
   fork). It listens on `127.0.0.1:47800` only and reads or writes any Mixxx
   control (`[Channel1],play`, `[Channel1],bpm`, `[Channel1],pitch` ...). It can
   also load a track by file path.
2. **This MCP server** (Node/TypeScript). It talks to that port and reads your
   Mixxx library database read-only. It gives Claude higher-level DJ tools, and
   it runs the fades itself so they stay smooth however fast Claude replies.

```
Claude ⇄ mixxx-mcp (stdio) ⇄ TCP 127.0.0.1:47800 ⇄ Mixxx (this fork)
              └── reads mixxxdb.sqlite (read-only)
```

## What Claude can do

| Area | Tools |
| --- | --- |
| See what's happening | `mixxx_status`, `get_deck` |
| Library | `search_library` (text, BPM range, key or Camelot code, genre, rating), `get_track` (with cue, intro and outro points), `list_collections`, `get_collection` |
| Decks | `load_track`, `deck_control` (play, pause, cue, sync, keylock ...), `seek` (time, cue, intro, outro, hotcue), `loop`, `hotcue` |
| Tempo and key | `set_tempo` (BPM, %, match another deck including half/double time, gradual ramp), `set_key` (semitones, smallest harmonic shift, Mixxx key sync, reset) |
| Mixer | `mixer` (fader, gain, 3-band EQ, filter, crossfader, with timed fades) |
| Planning | `analyze_transition`, `suggest_next` (Camelot compatibility + tempo + genre + rating), `plan_set` (orders a whole set and can ramp BPM from a start to an end tempo) |
| Mixing | `prepare_deck`, `transition` (bass swap, crossfade, filter or cut; N bars; starts now, on the next beat, at the outro, or timed automatically), `transition_status`, `cancel_transition` |
| Hands-free | `autopilot` (start, stop, configure), `queue` |
| Anything else | `get_control`, `set_control`, `list_controls` for raw access to every Mixxx control |

How mixing works:

- **Tempo:** the incoming deck gets Mixxx sync and keylock, so it locks to the
  outgoing deck. Half and double time are handled. After the mix, the
  autopilot can ease the new track back to its own BPM, or to a target BPM,
  over a few bars.
- **Key:** with `match_key: "auto"`, the incoming track is shifted by the
  smallest number of semitones (default up to ±2) that makes it mix
  harmonically on the Camelot wheel.
- **Timing:** `start: "auto"` begins the transition so it finishes at the
  outgoing track's outro cue, or just before the end if there is no outro cue.
  It always starts on a beat.

## Setup on Windows

### 1. Build this Mixxx fork

```bat
git clone https://github.com/nrknithin/mixxx
cd mixxx
git checkout claude-remote-control
```

Then follow Mixxx's own Windows build guide. You need Visual Studio 2022 with
the C++ workload, CMake and Git. The script below downloads the prebuilt
dependencies (about 2.5 GB download, 9 GB on disk):

```bat
tools\windows_buildenv.bat
```

After that, build with CMake as the guide describes. Full details:
https://github.com/mixxxdj/mixxx/wiki#compile-mixxx-from-source-code

Start your build of Mixxx. Its log should contain:

```
RemoteControlServer Listening on 127.0.0.1:47800 (no token)
```

Optional settings, in `%LOCALAPPDATA%\Mixxx\mixxx.cfg`:

```
[RemoteControl]
Enabled 1
Port 47800
Token some-secret
```

### 2. Build the MCP server

You need Node.js 22.13 or newer.

```bat
cd tools\mixxx-mcp
npm install
npm run build
```

### 3. Connect Claude

**Claude Desktop:** edit `%APPDATA%\Claude\claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "mixxx": {
      "command": "node",
      "args": ["C:\\path\\to\\mixxx\\tools\\mixxx-mcp\\dist\\index.js"]
    }
  }
}
```

**Claude Code:**

```bat
claude mcp add mixxx -- node C:\path\to\mixxx\tools\mixxx-mcp\dist\index.js
```

Environment variables, all optional:

| Variable | Default |
| --- | --- |
| `MIXXX_HOST` | `127.0.0.1` |
| `MIXXX_PORT` | `47800` |
| `MIXXX_TOKEN` | none; set it if you set `Token` in mixxx.cfg |
| `MIXXX_DB` | `%LOCALAPPDATA%\Mixxx\mixxxdb.sqlite` (Windows), `~/.mixxx/mixxxdb.sqlite` (Linux) |

Analyse your library in Mixxx first, so tracks have BPM, key and intro/outro
cues. The planner depends on them.

## Things to ask Claude

- "What's on the decks right now?"
- "Find me house tracks between 122 and 126 BPM in 8A or 9A."
- "Plan a 90-minute set from track 512, building from 120 to 128 BPM, and queue it."
- "Load the best next track on deck 2 and bass-swap into it over 16 bars when deck 1 reaches its outro."
- "Pitch deck 2 so it's harmonically compatible with deck 1."
- "Run the autopilot with filter transitions, 8 bars, using my 'Warmup' crate."

## Development

```bash
npm test   # builds, then runs unit tests and end-to-end tests against a simulated Mixxx
```

`src/test/fake-mixxx.ts` simulates the control server, so the tests need no
audio hardware.

## Limits

- Mixxx has no bar or phrase markers, so transitions start on a beat, not
  necessarily on a downbeat. Set intro and outro cues in Mixxx for
  phrase-accurate timing.
- The autopilot uses two decks, 1 and 2 by default.
- Mixing uses the channel faders. If the two decks are on opposite crossfader
  sides, the crossfader is centered first.

<!-- AI-generated text (Claude, an AI agent): end -->

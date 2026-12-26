# Blackjack Advisor

[![Desktop builds](https://github.com/sawyerpham/blackjackadvisor/actions/workflows/desktop.yml/badge.svg)](https://github.com/sawyerpham/blackjackadvisor/actions/workflows/desktop.yml)

A desktop decision engine for blackjack. It reads cards from a live table window,
tracks the remaining shoe, computes the expected value of every legal action and
displays the best play. The app updates itself on Windows and macOS.

**Stack:** Rust, Tauri, JavaScript, Playwright, SQLite, GitHub Actions

## Results

| Measure | Result |
| --- | --- |
| Solver speed, 595 uncached positions | 87.6 s in the original TypeScript engine, 0.80 s in Rust (109× faster) |
| Agreement with the original engine | All 1,868 action values match to within 10⁻¹² |
| Accuracy against published tables | 34 action values within 10⁻⁶ of a betting unit |
| macOS update download | 8.8 MB, compared with 228 MB for the full app |

Timings are from a single run on an Apple M1 Pro. The parity and accuracy checks
run in CI on Windows and macOS.

## Engineering highlights

- **Solver rewritten in Rust.** The original TypeScript engine is kept only as a
  test reference. Tests compare every action value, recommendation and natural
  across all 550 two-card starting positions and 45 rule and shoe variations.
- **Card recognition without a machine learning library.** Rust segments glyphs
  from raw pixels and matches them against rank templates. Advice appears only
  after two consecutive matching reads. Ambiguous cards withhold it.
- **Fail-safe automation.** Optional controls operate an isolated browser table.
  The app confirms each click on screen, enforces session and loss limits, and
  stops when the Rust and JavaScript decisions differ. A global shortcut halts
  it from any application.
- **Durable records.** Every automated wager is written to SQLite before the
  click is sent, so an interrupted action remains visible after a crash.
- **Secure updates.** Packages are signed in CI and verified before publication
  and again before installation. Each signature is bound to its version, which
  blocks a tampered manifest from relabeling an older release. Installation
  waits until the last session closes.
- **Local by design.** Screen pixels stay on the device, and captured images are
  never saved.

## Architecture

```mermaid
flowchart LR
  A[Isolated Chromium table] -->|screenshots| B[Controller interface]
  B -->|rank crops| C[Rust recognition]
  C --> D[Shoe tracker]
  D --> E[Rust EV solver]
  E --> F[Action, EV and dealer odds]
  F --> B
  B -->|approved clicks| G[Bridge safety checks]
  G --> A
  G --> H[(SQLite history)]
```

```
desktop/   Tauri app in Rust: recognition, solver, bet sizing, updater
ui/        Controller interface: calibration, shoe tracking, history
bridge/    Chromium control, safety limits, SQLite storage
test/      Solver parity, safety, history and simulated-table tests
scripts/   Build, packaging and release signing
vendor/    Original TypeScript engine, used as the test reference
```

## Operating modes

| Mode | Behavior |
| --- | --- |
| Manual (default) | Counts cards and displays advice |
| Shadow | Logs hypothetical bets and decisions without clicking |
| Semi-auto | Requests approval for each wager, double and split |
| Auto play | Plays hands after a manually placed bet |
| Auto bet | Places opening bets and leaves play manual |
| Full auto | Automates both phases within the configured limits |

Clicks are disabled at launch and require explicit confirmation.

## Findings

An earlier version of the project recorded a live table's data feed. The results
showed little practical value in playing it. Only **52.6%** of each shoe was dealt, measured over 35 shoes. Selective play produced an estimated edge of **+0.664%**, but at 14.6 hands per hour, reaching
95% confidence of a profit would take about **15,000 hours**.

## Running locally

Packaged versions are published under
[Releases](https://github.com/sawyerpham/blackjackadvisor/releases) for Windows
x64 and Apple Silicon Macs. Building from source requires Node.js 22.18 or later
and stable Rust, plus the MSVC build tools on Windows or the Xcode command line
tools on macOS.

```bash
npm ci
npx playwright install chromium
npm start          # run the app
npm test           # run every check
npm run build      # package for the current platform
```

## Testing

- **Solver:** parity with the reference engine and published expected values
- **Controller:** recognition, calibration and clicks on a simulated table, using
  the same Rust code as the app
- **Safety and history:** limits, approvals, interrupted clicks and data migration
- **Packaging:** Windows install, update and removal, and a signed update applied
  to a temporary copy of the Mac app

GitHub Actions builds and tests both platforms on each push. No test uses a live
table or real funds.

## Limitations

- Split hands are evaluated independently. In two published resplit examples,
  the result differs by less than 0.001 units.
- Recognition works best with upright, high-contrast ranks. Compatibility with
  live casino layouts has not been verified.
- Packages lack Apple notarization and a Windows publisher certificate, so both
  systems may show a warning on first launch.

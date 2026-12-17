# CLAUDE.md

TypeScript library (npm `tasmota-webserial-esptool`) that flashes and reads
Espressif chips from the browser: Web Serial on desktop, WebUSB on Android.
`index.html` + `js/script.js` is the web UI that uses it (GitHub Pages).
Sibling project with the same `esp_loader.ts` lineage: `Jason2866/esp32tool`.

## Layout

- `src/esp_loader.ts`: `ESPLoader` (ROM) and `EspStubLoader` (stub): connect,
  resets, read loop, flash read/write, console mode. Almost all logic is here.
- `src/const.ts`: chip families, registers, commands, timeouts.
- `src/index.ts`: package exports, `connect()` / `connectWithPort()`.
- `src/stubs/`: flasher stub images. `src/md5.ts`: MD5 for flash read checks.
- `js/webusb-serial.js`: WebUSB adapter with a Web Serial-like `SerialPort` API.
- `test/`: `node:test` tests against the built bundle `dist/web/index.js`,
  with a mock port in `test/helpers/mock-port.mjs`.
- `API_REFERENCE.md`: public API doc. Update it when the public API or its
  behavior changes.

## Commands

- `npm run build`: `tsc` + rollup, copies the bundle to `js/modules/esptool.js`
- `npm test`: needs a build first (tests import `dist/web/index.js`)
- `npm run lint` (eslint on `src/`), `npm exec -- prettier --check src test`
- `npm run develop`: watch build + local server on port 5004

CI (`ci.yml`) runs build, tests and prettier on Node 20.
`tsconfig` targets ES2019, so no `Error` `{ cause }` option and no newer lib APIs.

## Generated files

- `js/modules/esptool.js` and `dist/` are built and committed by CI
  (`build_upload.yml`, "Github Action: Updated dist files"). Do not commit
  local builds of them: after `npm run build`, run
  `git checkout js/modules/esptool.js`.
- Every push runs `build_upload.yml`, which publishes to npm when the version
  in `package.json` is new and deploys GitHub Pages. Do not bump the version
  unless asked.

## Rules

- **Never remove a reset strategy.** Upstream esptool (Python) does not run
  over Web Serial or WebUSB; the extra sequences (inverted DTR/RTS, WebUSB
  and adapter-specific variants, extra delays) are needed there. Align with
  upstream esptool by adding or reordering, not by deleting.
- **Recover instead of failing the job.** Closing/reopening the port, baud
  rate changes, `disconnect()`, `releaseReaderWriter()` and console mode
  force-release stuck stream locks and retry. Do not add throws on these
  paths where recovery is possible; `disconnect()` must never throw.
- **Detect at runtime, not from chip lists.** Whether a native USB port drops
  during a reset is observed (`watchPortDisconnect`), not assumed per chip.
- **Reset behavior follows upstream esptool / esp_pylib** per chip (watchdog
  vs RTS reset, timings, force-download flag). Leaving a download mode entered
  with BOOT uses a watchdog reset only on ESP32-C3, C5, C61, S3, P4 and S31;
  C6, H2, H21 and H4 must not get one (C6 can freeze, H-series has none).
- **Events are dispatched on the ROM loader** (the object `connect()`
  returns), also for calls made on the stub: use `(this._parent ?? this)`.
  Keep existing event names and `reason` strings; apps depend on them.
- **The read loop is owned by a generation counter.** A detached loop must not
  touch shared state; only the current loop calls `finishReadLoop()`.
- **Both transports matter.** Changes to I/O must work with Web Serial and
  with the WebUSB adapter (`port.isWebUSB`), and with USB-UART bridges
  (CH34x, CP210x, FTDI) as well as Espressif native USB (USB-Serial/JTAG
  PID `0x1001`, USB-OTG PIDs `0x0002` S2, `0x0009` S3, `0x0012` P4,
  `0x0020` S31).
- `requestPort()` only works from a user gesture: the library dispatches an
  event; the UI shows a dialog with a button that calls it.
- UI text that comes from the device goes through HTML escaping before it is
  added to the log (`logMsg` writes `innerHTML`).

## Tests

- New behavior in `src/` gets a test in `test/`. Check that a new test fails
  on the old code.
- Hardware behavior (resets, port changes) is simulated with the mock port:
  `onSignals` hooks, `dropsOnReset`, per-stream stuck reads.

## Reviews

Focus on correctness on real hardware: stream lock handling, port
close/reopen races, timeouts that can hang, reset sequences and timings per
chip, Web Serial vs WebUSB differences, and regressions against the rules
above. Do not suggest removing reset strategies or replacing recovery with
throwing.

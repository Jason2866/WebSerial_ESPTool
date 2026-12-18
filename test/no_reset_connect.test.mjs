// Connecting without a reset (esptool --before no-reset).
//
// A native USB-OTG chip (e.g. ESP32-S2) that already waits in download mode
// must not be reset again: the device would re-enumerate and its port would
// disappear. initialize({ noReset: true }) only syncs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { startLoader } from "./helpers/mock-port.mjs";

test("connectWithoutReset syncs without touching DTR/RTS", async () => {
  const { port, loader } = await startLoader({
    usbVendorId: 0x303a,
    usbProductId: 0x0002,
  });
  let synced = 0;
  loader.sync = async () => {
    synced++;
    return true;
  };
  await loader.connectWithoutReset();
  assert.equal(synced, 1);
  assert.equal(port.signals.length, 0, "no DTR/RTS changes");
});

test("connectWithoutReset fails when the chip does not answer", async () => {
  const { port, loader } = await startLoader({
    usbVendorId: 0x303a,
    usbProductId: 0x0002,
  });
  loader.sync = async () => {
    throw new Error("Couldn't sync to ESP. Try resetting.");
  };
  await assert.rejects(loader.connectWithoutReset(), /Couldn't sync/);
  assert.equal(port.signals.length, 0, "no reset as a fallback");
});

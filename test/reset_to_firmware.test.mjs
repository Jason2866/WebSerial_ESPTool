// Bootloader -> firmware mode switch tests.
//
// Chips without a usable watchdog reset are switched to firmware with a
// classic (RTS) reset. Whether their native USB port drops off the bus during
// that reset must be observed, not assumed from the chip family.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  CHIP_FAMILY_ESP32C3,
  CHIP_FAMILY_ESP32C5,
  CHIP_FAMILY_ESP32C6,
  CHIP_FAMILY_ESP32C61,
  CHIP_FAMILY_ESP32H2,
  CHIP_FAMILY_ESP32H21,
  CHIP_FAMILY_ESP32H4,
} from "../dist/web/index.js";
import { sleep, startLoader } from "./helpers/mock-port.mjs";

const ESPRESSIF_VID = 0x303a;
const USB_JTAG_SERIAL_PID = 0x1001;

// Chips with USB-Serial/JTAG that are reset to firmware with a classic reset
const CLASSIC_RESET_CHIPS = [
  ["ESP32-C3", CHIP_FAMILY_ESP32C3],
  ["ESP32-C5", CHIP_FAMILY_ESP32C5],
  ["ESP32-C6", CHIP_FAMILY_ESP32C6],
  ["ESP32-C61", CHIP_FAMILY_ESP32C61],
  ["ESP32-H2", CHIP_FAMILY_ESP32H2],
  ["ESP32-H21", CHIP_FAMILY_ESP32H21],
  ["ESP32-H4", CHIP_FAMILY_ESP32H4],
];

/**
 * Loader on a native USB-Serial/JTAG port. With `dropsOnReset`, asserting
 * RTS (chip reset) makes the device fall off the bus like a re-enumerating
 * USB device: the port dispatches "disconnect" and its streams go away.
 */
async function startNativeUsbLoader(
  chipName,
  chipFamily,
  { dropsOnReset, webUsb = false },
) {
  const ctx = await startLoader({
    usbVendorId: ESPRESSIF_VID,
    usbProductId: USB_JTAG_SERIAL_PID,
  });
  const { port, loader } = ctx;
  if (webUsb) port.isWebUSB = true;
  loader.chipFamily = chipFamily;
  loader.chipName = chipName;

  port.onSignals = (signals) => {
    if (dropsOnReset && signals.requestToSend === true && port.readable) {
      setTimeout(() => {
        port.readable = null;
        port.writable = null;
        port.dispatchEvent(new Event("disconnect"));
      }, 20);
    }
  };
  return ctx;
}

describe(
  "classic reset to firmware on USB-Serial/JTAG",
  { concurrency: true },
  () => {
    for (const [chipName, chipFamily] of CLASSIC_RESET_CHIPS) {
      test(`${chipName}: reports a port change when the port drops`, async () => {
        const { loader } = await startNativeUsbLoader(chipName, chipFamily, {
          dropsOnReset: true,
        });
        assert.equal(await loader.resetToFirmwareMode(), true);
      });

      test(`${chipName}: keeps the port when it stays connected`, async () => {
        const { port, loader } = await startNativeUsbLoader(
          chipName,
          chipFamily,
          { dropsOnReset: false },
        );
        assert.equal(await loader.resetToFirmwareMode(), false);
        assert.ok(port.readable, "port is still open");
        await loader.disconnect();
      });
    }
  },
);

test("ESP32-C6 on WebUSB (Android): detects the port dropping", async () => {
  const { loader } = await startNativeUsbLoader(
    "ESP32-C6",
    CHIP_FAMILY_ESP32C6,
    {
      dropsOnReset: true,
      webUsb: true,
    },
  );
  assert.equal(await loader.resetToFirmwareMode(), true);
});

test("external USB-UART bridge: classic reset, port stays, no wait", async () => {
  const { port, loader } = await startLoader(); // CP210x VID/PID
  loader.chipFamily = CHIP_FAMILY_ESP32C6;
  loader.chipName = "ESP32-C6";

  const start = Date.now();
  assert.equal(await loader.resetToFirmwareMode(), false);
  assert.ok(Date.now() - start < 1000, "no USB re-enumeration wait");
  assert.ok(
    port.signals.some((s) => s.requestToSend === true),
    "EN was pulsed via RTS",
  );
  await loader.disconnect();
});

test("enterConsoleMode: port dropped -> port change event, caller reopens", async () => {
  const { loader } = await startNativeUsbLoader(
    "ESP32-H2",
    CHIP_FAMILY_ESP32H2,
    {
      dropsOnReset: true,
    },
  );
  let portChange = null;
  loader.addEventListener("usb-otg-port-change", (e) => {
    portChange = e.detail;
  });

  assert.equal(await loader.enterConsoleMode(), true);
  assert.equal(portChange?.chipName, "ESP32-H2");
});

test("enterConsoleMode via the stub: port change event reaches the loader connect() returned", async () => {
  const { port, loader } = await startNativeUsbLoader(
    "ESP32-H2",
    CHIP_FAMILY_ESP32H2,
    { dropsOnReset: true },
  );
  // The stub delegates chip state to its parent, like runStub() sets it up
  const stub = new loader.constructor(port, loader.logger, loader);
  let onLoader = null;
  let onStub = false;
  loader.addEventListener("usb-otg-port-change", (e) => {
    onLoader = e.detail;
  });
  stub.addEventListener("usb-otg-port-change", () => {
    onStub = true;
  });

  assert.equal(await stub.enterConsoleMode(), true);
  assert.equal(onLoader?.chipName, "ESP32-H2");
  assert.equal(onLoader?.reason, "wdt-reset-to-firmware");
  assert.equal(onStub, false, "dispatched once, on the loader");
});

test("enterConsoleMode: port stays -> console can use the open port", async () => {
  const { port, loader } = await startNativeUsbLoader(
    "ESP32-C6",
    CHIP_FAMILY_ESP32C6,
    { dropsOnReset: false },
  );
  let portChange = false;
  loader.addEventListener("usb-otg-port-change", () => {
    portChange = true;
  });

  assert.equal(await loader.enterConsoleMode(), false);
  assert.equal(portChange, false);
  assert.ok(port.readable && !port.readable.locked, "port free for console");
  await sleep(0);
});

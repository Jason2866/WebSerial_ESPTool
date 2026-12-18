// Leaving a manually entered download mode (BOOT + EN) over USB-Serial/JTAG.
//
// The RTS reset over USB-Serial/JTAG is only a core reset and does not
// re-sample the boot strapping pins. When the ROM still answers afterwards,
// chips with a usable watchdog reset are reset with it (a full system reset);
// the others need the user to press EN or replug.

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
  CHIP_FAMILY_ESP32P4,
  CHIP_FAMILY_ESP32S3,
  CHIP_FAMILY_ESP32S31,
} from "../dist/web/index.js";
import { startChip, wrapReadable } from "./helpers/mock-port.mjs";

const USB_JTAG_SERIAL_PID = 0x1001;
const WDT_ENABLE = (1 << 31) | (5 << 28) | (1 << 8) | 2;

const WATCHDOG_CHIPS = [
  ["ESP32-C3", CHIP_FAMILY_ESP32C3, 0x60008000 + 0x90],
  ["ESP32-C5", CHIP_FAMILY_ESP32C5, 0x600b1c00],
  ["ESP32-C61", CHIP_FAMILY_ESP32C61, 0x600b1c00],
  ["ESP32-S3", CHIP_FAMILY_ESP32S3, 0x60008000 + 0x98],
  ["ESP32-P4", CHIP_FAMILY_ESP32P4, 0x50116000],
  ["ESP32-S31", CHIP_FAMILY_ESP32S31, 0x20801000],
];
const NO_WATCHDOG_CHIPS = [
  ["ESP32-C6", CHIP_FAMILY_ESP32C6],
  ["ESP32-H2", CHIP_FAMILY_ESP32H2],
  ["ESP32-H21", CHIP_FAMILY_ESP32H21],
  ["ESP32-H4", CHIP_FAMILY_ESP32H4],
];

/**
 * Chip on USB-Serial/JTAG whose port stays connected across the RTS (core)
 * reset. `stuckInDownload`: the ROM still answers SYNC afterwards. A watchdog
 * reset is a system reset that also resets USB-Serial/JTAG, so the port drops.
 */
async function startUsbJtagChip(
  chipName,
  chipFamily,
  { stuckInDownload, secureDownload = false },
) {
  const ctx = await startChip(chipName, chipFamily, {
    usbProductId: USB_JTAG_SERIAL_PID,
    secureDownload,
  });
  const { port, loader } = ctx;
  const logs = [];
  loader.logger = { log: (m) => logs.push(m), debug() {}, error() {} };

  let rtsResetDone = false;
  port.onSignals = (signals) => {
    if (signals.requestToSend === false) rtsResetDone = true;
  };
  ctx.syncProbes = 0;
  loader._sync = async () => {
    ctx.syncProbes++;
    return rtsResetDone && stuckInDownload;
  };
  const writeRegister = loader.writeRegister;
  loader.writeRegister = async (addr, value, mask) => {
    await writeRegister(addr, value, mask);
    if (value === WDT_ENABLE) {
      setTimeout(() => {
        port.readable = null;
        port.writable = null;
        port.dispatchEvent(new Event("disconnect"));
      }, 20);
    }
  };
  return { ...ctx, logs };
}

const wdtFired = (writes, config0) =>
  writes.some((w) => w.addr === config0 && w.value === WDT_ENABLE);

describe(
  "chips with a watchdog reset leave download mode",
  { concurrency: true },
  () => {
    for (const [name, family, config0] of WATCHDOG_CHIPS) {
      test(`${name}: still in download mode -> watchdog reset, port changes`, async () => {
        const { loader, writes } = await startUsbJtagChip(name, family, {
          stuckInDownload: true,
        });
        assert.equal(await loader.resetToFirmwareMode(), true);
        assert.ok(wdtFired(writes, config0), "watchdog reset sent");
      });

      test(`${name}: firmware started -> no watchdog reset`, async () => {
        const { loader, writes } = await startUsbJtagChip(name, family, {
          stuckInDownload: false,
        });
        assert.equal(await loader.resetToFirmwareMode(), false);
        assert.ok(!wdtFired(writes, config0));
        await loader.disconnect();
      });
    }
  },
);

describe(
  "chips without a watchdog reset ask for EN / replug",
  { concurrency: true },
  () => {
    for (const [name, family] of NO_WATCHDOG_CHIPS) {
      test(`${name}: still in download mode -> no watchdog, user hint`, async () => {
        const { loader, writes, logs } = await startUsbJtagChip(name, family, {
          stuckInDownload: true,
        });
        assert.equal(await loader.resetToFirmwareMode(), false);
        assert.ok(!writes.some((w) => w.value === WDT_ENABLE), "no watchdog");
        assert.ok(
          logs.some((m) => /Press the EN\/RESET button or replug/.test(m)),
          "user is told to press EN or replug",
        );
        await loader.disconnect();
      });
    }
  },
);

test("Secure Download Mode: no watchdog reset, user hint", async () => {
  const { loader, writes, logs } = await startUsbJtagChip(
    "ESP32-S3",
    CHIP_FAMILY_ESP32S3,
    { stuckInDownload: true, secureDownload: true },
  );
  assert.equal(await loader.resetToFirmwareMode(), false);
  assert.ok(!writes.some((w) => w.value === WDT_ENABLE));
  assert.ok(logs.some((m) => /Press the EN\/RESET button/.test(m)));
  await loader.disconnect();
});

test("failed security query: no watchdog reset, user hint", async () => {
  const { loader, writes, logs } = await startUsbJtagChip(
    "ESP32-C3",
    CHIP_FAMILY_ESP32C3,
    { stuckInDownload: true },
  );
  loader.getSecurityInfo = async () => {
    throw new Error("Timed out waiting for packet");
  };
  assert.equal(await loader.resetToFirmwareMode(), false);
  assert.ok(!writes.some((w) => w.value === WDT_ENABLE));
  assert.ok(logs.some((m) => /Press the EN\/RESET button/.test(m)));
  await loader.disconnect();
});

test("WebUSB: streams are recreated before the download mode probe", async () => {
  const ctx = await startUsbJtagChip("ESP32-C3", CHIP_FAMILY_ESP32C3, {
    stuckInDownload: true,
  });
  const { port, loader } = ctx;
  // The WebUSB adapter keeps a canceled stream until recreateStreams()
  port.isWebUSB = true;
  const order = [];
  port.recreateStreams = async () => {
    order.push("recreate");
    port.readable = wrapReadable(
      new ReadableStream({
        start: (controller) => {
          port.controller = controller;
        },
      }),
      port,
    );
  };
  const sync = loader._sync;
  loader._sync = async () => {
    order.push("probe");
    return sync();
  };

  assert.equal(await loader.resetToFirmwareMode(), true);
  assert.equal(order[0], "recreate", "fresh stream before the first probe");
});

test("port dropped during the RTS reset: no download mode probe", async () => {
  const ctx = await startUsbJtagChip("ESP32-C3", CHIP_FAMILY_ESP32C3, {
    stuckInDownload: true,
  });
  ctx.port.onSignals = (signals) => {
    if (signals.requestToSend === true && ctx.port.readable) {
      setTimeout(() => {
        ctx.port.readable = null;
        ctx.port.writable = null;
        ctx.port.dispatchEvent(new Event("disconnect"));
      }, 20);
    }
  };
  assert.equal(await ctx.loader.resetToFirmwareMode(), true);
  assert.equal(ctx.syncProbes, 0);
});

test("hardReset(): also leaves download mode with a watchdog reset", async () => {
  const { loader, writes } = await startUsbJtagChip(
    "ESP32-C3",
    CHIP_FAMILY_ESP32C3,
    { stuckInDownload: true },
  );
  await loader.hardReset(false);
  assert.ok(wdtFired(writes, 0x60008000 + 0x90));
});

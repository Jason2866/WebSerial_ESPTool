// Reset behaviour aligned with upstream Espressif esptool (v5.7, esp_pylib 1.2).
//
// Register addresses below are copied from upstream esptool/targets/*.py, so
// these tests also cross-check the constants in src/const.ts.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  CHIP_FAMILY_ESP32C3,
  CHIP_FAMILY_ESP32C5,
  CHIP_FAMILY_ESP32C6,
  CHIP_FAMILY_ESP32C61,
  CHIP_FAMILY_ESP32H2,
  CHIP_FAMILY_ESP32P4,
  CHIP_FAMILY_ESP32S2,
  CHIP_FAMILY_ESP32S3,
  CHIP_FAMILY_ESP32S31,
  ManualResetRequiredError,
} from "../dist/web/index.js";
import { startChip, startLoader } from "./helpers/mock-port.mjs";

const ESPRESSIF_VID = 0x303a;
const USB_JTAG_SERIAL_PID = 0x1001;
// USB-OTG ROM download mode PIDs
const OTG_PID = {
  [CHIP_FAMILY_ESP32S2]: 0x0002,
  [CHIP_FAMILY_ESP32S3]: 0x0009,
  [CHIP_FAMILY_ESP32P4]: 0x0012,
  [CHIP_FAMILY_ESP32S31]: 0x0020,
};

// Upstream esptool register addresses
const REG = {
  S2_STRAP: 0x3f404038,
  S2_OPTION1: 0x3f408128,
  S3_STRAP: 0x60004038,
  S3_OPTION1: 0x6000812c,
  P4_OPTION1: 0x50110008,
  S31_SYS_CTRL: 0x20700008,
  S2_WDT_CONFIG0: 0x3f408000 + 0x94,
  S3_WDT_CONFIG0: 0x60008000 + 0x98,
  P4_WDT_CONFIG0: 0x50116000,
  S31_WDT_CONFIG0: 0x20801000,
  C3_WDT_CONFIG0: 0x60008000 + 0x90,
  C6_LP_WDT_CONFIG0: 0x600b1c00,
};
const SPI_BOOT_MASK = 1 << 3; // GPIO strap: "not download mode"
const WDT_ENABLE = (1 << 31) | (5 << 28) | (1 << 8) | 2;

const wdtFired = (writes, config0) =>
  writes.some((w) => w.addr === config0 && w.value === WDT_ENABLE);

/** How long EN (RTS) was held low in the last RTS reset, in ms. */
function enHoldMs(signals) {
  const low = signals.findLastIndex((s) => s.requestToSend === true);
  const high = signals.findIndex(
    (s, i) => i > low && s.requestToSend === false,
  );
  assert.ok(low >= 0 && high > low, "an RTS (EN) pulse was sent");
  return signals[high].t - signals[low].t;
}

describe(
  "reset to firmware: esptool hard_reset() per chip",
  { concurrency: true },
  () => {
    for (const [name, family, option1] of [
      ["ESP32-S3", CHIP_FAMILY_ESP32S3, REG.S3_OPTION1],
      ["ESP32-P4", CHIP_FAMILY_ESP32P4, REG.P4_OPTION1],
      ["ESP32-S31", CHIP_FAMILY_ESP32S31, REG.S31_SYS_CTRL],
    ]) {
      test(`${name} USB-Serial/JTAG: clears force-download, RTS reset (no watchdog)`, async () => {
        const forceDlMask = family === CHIP_FAMILY_ESP32S3 ? 0x1 : 0x4;
        const { port, loader, writes, mem } = await startChip(name, family, {
          usbProductId: USB_JTAG_SERIAL_PID,
          registers: { [option1]: forceDlMask },
        });

        await loader.resetToFirmwareMode();

        assert.equal(
          mem.get(option1) & forceDlMask,
          0,
          "force-download cleared",
        );
        assert.ok(
          !writes.some((w) => w.value === WDT_ENABLE),
          "no watchdog reset",
        );
        assert.ok(port.signals.some((s) => s.requestToSend === true));
        assert.equal(port.opens, 1, "no ROM/baud round trip");
      });
    }

    // Deviation from esptool (tested on hardware): download mode from the
    // BOOT button cannot be left by any software reset on the S2, so no
    // reset is sent and the caller is asked for a hardware reset.
    test("ESP32-S2 USB-OTG, BOOT strap, no force-download: no reset, manual reset required", async () => {
      const { port, loader, writes } = await startChip(
        "ESP32-S2",
        CHIP_FAMILY_ESP32S2,
        {
          usbProductId: OTG_PID[CHIP_FAMILY_ESP32S2],
          registers: { [REG.S2_STRAP]: 0 },
        },
      );
      const signalsBefore = port.signals.length;
      await assert.rejects(
        loader.resetToFirmwareMode(),
        ManualResetRequiredError,
      );
      assert.ok(!wdtFired(writes, REG.S2_WDT_CONFIG0), "no watchdog reset");
      assert.equal(port.signals.length, signalsBefore, "no line reset");
    });

    test("ESP32-S2 USB-OTG, BOOT strap: resetToFirmware() passes the error on", async () => {
      const { loader } = await startChip("ESP32-S2", CHIP_FAMILY_ESP32S2, {
        usbProductId: OTG_PID[CHIP_FAMILY_ESP32S2],
        registers: { [REG.S2_STRAP]: 0 },
      });
      await assert.rejects(loader.resetToFirmware(), ManualResetRequiredError);
    });

    test("ESP32-S2 USB-OTG, SPI boot strap set: RTS reset with USB timing", async () => {
      const { port, loader, writes } = await startChip(
        "ESP32-S2",
        CHIP_FAMILY_ESP32S2,
        {
          usbProductId: OTG_PID[CHIP_FAMILY_ESP32S2],
          registers: { [REG.S2_STRAP]: SPI_BOOT_MASK },
        },
      );
      await loader.resetToFirmwareMode();
      assert.ok(!wdtFired(writes, REG.S2_WDT_CONFIG0), "no watchdog reset");
      assert.ok(enHoldMs(port.signals) >= 190, "EN held ~200 ms (USB)");
    });

    test("ESP32-S2 USB-OTG, force-download set: RTS reset (S2 does not clear it)", async () => {
      const { loader, writes } = await startChip(
        "ESP32-S2",
        CHIP_FAMILY_ESP32S2,
        {
          usbProductId: OTG_PID[CHIP_FAMILY_ESP32S2],
          registers: { [REG.S2_OPTION1]: 0x1 },
        },
      );
      await loader.resetToFirmwareMode();
      assert.ok(!wdtFired(writes, REG.S2_WDT_CONFIG0), "no watchdog reset");
    });

    test("ESP32-S3 USB-OTG, force-download set: cleared, then watchdog reset", async () => {
      const { loader, writes, mem } = await startChip(
        "ESP32-S3",
        CHIP_FAMILY_ESP32S3,
        {
          usbProductId: OTG_PID[CHIP_FAMILY_ESP32S3],
          registers: { [REG.S3_OPTION1]: 0x1 },
        },
      );
      assert.equal(await loader.resetToFirmwareMode(), true);
      assert.equal(mem.get(REG.S3_OPTION1) & 0x1, 0);
      assert.ok(wdtFired(writes, REG.S3_WDT_CONFIG0));
    });

    test("ESP32-P4 USB-OTG: watchdog reset", async () => {
      const { loader, writes } = await startChip(
        "ESP32-P4",
        CHIP_FAMILY_ESP32P4,
        {
          usbProductId: OTG_PID[CHIP_FAMILY_ESP32P4],
        },
      );
      assert.equal(await loader.resetToFirmwareMode(), true);
      assert.ok(wdtFired(writes, REG.P4_WDT_CONFIG0));
    });

    test("ESP32-S31 USB-OTG: watchdog reset, but RTS reset in secure download mode", async () => {
      const normal = await startChip("ESP32-S31", CHIP_FAMILY_ESP32S31, {
        usbProductId: OTG_PID[CHIP_FAMILY_ESP32S31],
      });
      await normal.loader.resetToFirmwareMode();
      assert.ok(wdtFired(normal.writes, REG.S31_WDT_CONFIG0));

      const sdm = await startChip("ESP32-S31", CHIP_FAMILY_ESP32S31, {
        usbProductId: OTG_PID[CHIP_FAMILY_ESP32S31],
        secureDownload: true,
      });
      await sdm.loader.resetToFirmwareMode();
      assert.ok(!wdtFired(sdm.writes, REG.S31_WDT_CONFIG0));
    });

    test("ESP32-S31 USB-OTG: failed security query -> RTS reset, no watchdog", async () => {
      const ctx = await startChip("ESP32-S31", CHIP_FAMILY_ESP32S31, {
        usbProductId: OTG_PID[CHIP_FAMILY_ESP32S31],
      });
      ctx.loader.getSecurityInfo = async () => {
        throw new Error("Timed out waiting for packet");
      };
      await ctx.loader.resetToFirmwareMode();
      assert.ok(!wdtFired(ctx.writes, REG.S31_WDT_CONFIG0));
    });

    test("ESP32-C5 USB-Serial/JTAG: RTS reset with USB timing (EN 200 ms)", async () => {
      const { port, loader } = await startChip(
        "ESP32-C5",
        CHIP_FAMILY_ESP32C5,
        {
          usbProductId: USB_JTAG_SERIAL_PID,
        },
      );
      await loader.resetToFirmwareMode();
      assert.ok(enHoldMs(port.signals) >= 190);
    });

    test("ESP32-C6 USB-Serial/JTAG: RTS reset with UART timing (EN 100 ms)", async () => {
      const { port, loader } = await startChip(
        "ESP32-C6",
        CHIP_FAMILY_ESP32C6,
        {
          usbProductId: USB_JTAG_SERIAL_PID,
        },
      );
      await loader.resetToFirmwareMode();
      const hold = enHoldMs(port.signals);
      assert.ok(hold >= 90 && hold < 190, `EN held ${hold} ms`);
    });
  },
);

describe(
  "watchdog reset: esptool watchdog_reset() per chip",
  { concurrency: true },
  () => {
    for (const [name, family, config0] of [
      ["ESP32-C3", CHIP_FAMILY_ESP32C3, REG.C3_WDT_CONFIG0],
      ["ESP32-C5", CHIP_FAMILY_ESP32C5, REG.C6_LP_WDT_CONFIG0],
      ["ESP32-C61", CHIP_FAMILY_ESP32C61, REG.C6_LP_WDT_CONFIG0],
    ]) {
      test(`${name}: supported`, async () => {
        const { loader, writes } = await startChip(name, family, {});
        await loader.watchdogReset();
        assert.ok(wdtFired(writes, config0));
      });
    }

    for (const [name, family] of [
      ["ESP32-C6", CHIP_FAMILY_ESP32C6],
      ["ESP32-H2", CHIP_FAMILY_ESP32H2],
    ]) {
      test(`${name}: not supported, falls back to a classic hard reset`, async () => {
        const { port, loader, writes } = await startChip(name, family, {});
        await loader.watchdogReset();
        assert.equal(writes.length, 0, "no watchdog registers written");
        assert.ok(port.signals.some((s) => s.requestToSend === true));
        await loader.disconnect();
      });
    }
  },
);

describe("bootloader reset sequences: esp_pylib", () => {
  test("UnixTight: same DTR/RTS order as unix_tight_bootloader_reset", async () => {
    const { port, loader } = await startChip("ESP32", 0x32, {});
    await loader.hardResetUnixTight();
    const pairs = port.signals
      .filter((s) => "requestToSend" in s && "dataTerminalReady" in s)
      .map((s) => [s.dataTerminalReady, s.requestToSend]);
    assert.deepEqual(pairs, [
      [false, false],
      [true, true],
      [false, true], // IO0=HIGH, EN=LOW
      [true, false], // IO0=LOW, EN=HIGH
      [false, false],
    ]);
    await loader.disconnect();
  });

  test("UnixTight / Classic: IO0 released after the given reset delay", async () => {
    const { port, loader } = await startChip("ESP32", 0x32, {});
    await loader.hardResetClassic(550);
    const enRelease = port.signals.findIndex(
      (s) => s.requestToSend === false && s.dataTerminalReady === true,
    );
    const io0Release = port.signals.findIndex(
      (s, i) => i > enRelease && s.dataTerminalReady === false,
    );
    const delay = port.signals[io0Release].t - port.signals[enRelease].t;
    assert.ok(delay >= 540, `IO0 released after ${delay} ms`);
    await loader.disconnect();
  });

  test("CP2102C (hardware flow control): no trailing IO0 write", async () => {
    const ctx = await startLoader({
      usbVendorId: 0x10c4,
      usbProductId: 0xea64,
    });
    await ctx.loader.hardResetClassic();
    const last = ctx.port.signals.at(-1);
    assert.deepEqual(
      [last.dataTerminalReady, last.requestToSend],
      [true, false],
      "sequence ends at IO0=LOW, EN=HIGH",
    );
    await ctx.loader.disconnect();
  });
});

describe(
  "bootloader entry: esptool connect() strategies",
  { concurrency: true },
  () => {
    /** Run connectWithResetStrategies with sync always failing; record resets. */
    async function strategiesTried(portOptions, { webUsb = false } = {}) {
      const ctx = await startLoader(portOptions);
      const { loader } = ctx;
      if (webUsb) ctx.port.isWebUSB = true;
      const calls = [];
      for (const name of [
        "hardResetUnixTight",
        "hardResetClassic",
        "hardResetUSBJTAGSerial",
        "hardResetUSBJTAGSerialInvertedDTRWebUSB",
        "hardResetInvertedWebUSB",
        "hardResetInvertedRTSWebUSB",
        "hardResetInvertedDTRWebUSB",
        "hardResetClassicLongDelayWebUSB",
        "hardResetClassicShortDelayWebUSB",
      ]) {
        loader[name] = async (delay) =>
          calls.push(delay === undefined ? name : `${name}(${delay})`);
      }
      loader.syncWithTimeout = async () => false;
      loader.sync = async () => {
        throw new Error("no sync");
      };
      loader.drainInputBuffer = async () => {};
      await assert.rejects(
        loader.connectWithResetStrategies(),
        /Couldn't sync/,
      );
      await loader.disconnect();
      return calls;
    }

    test("Web Serial, USB-UART bridge: esptool order, 7 attempts", async () => {
      assert.deepEqual(await strategiesTried(), [
        "hardResetUnixTight",
        "hardResetUnixTight(550)",
        "hardResetClassic",
        "hardResetClassic(550)",
        "hardResetUSBJTAGSerial", // Web Serial fallback, kept
        "hardResetUnixTight",
        "hardResetUnixTight(550)",
      ]);
    });

    test("Web Serial, USB-Serial/JTAG: USB-JTAG sequence first, all kept", async () => {
      const calls = await strategiesTried({
        usbVendorId: ESPRESSIF_VID,
        usbProductId: USB_JTAG_SERIAL_PID,
      });
      assert.equal(calls[0], "hardResetUSBJTAGSerial");
      assert.equal(calls.length, 7);
    });

    test("WebUSB CP2102: all WebUSB strategies kept, extra-delay variants added", async () => {
      const calls = await strategiesTried(
        { usbVendorId: 0x10c4, usbProductId: 0xea60 },
        { webUsb: true },
      );
      assert.deepEqual(calls, [
        "hardResetUnixTight",
        "hardResetClassic",
        "hardResetInvertedWebUSB",
        "hardResetInvertedRTSWebUSB",
        "hardResetInvertedDTRWebUSB",
        "hardResetUnixTight(550)",
        "hardResetClassic(550)",
      ]);
    });
  },
);

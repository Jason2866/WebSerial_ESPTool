// Shared test helpers: a mock Web Serial port built on real Web Streams.

import { ESPLoader } from "../../dist/web/index.js";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function namedError(name, message) {
  const err = new Error(message);
  err.name = name;
  return err;
}

/**
 * Wrap a ReadableStream so that, once it is marked as `port.stuckStream`, its
 * reader hangs like a wedged driver: cancel() never settles and a pending
 * read() never finishes. Only releaseLock() (which rejects the pending read)
 * frees it. Streams created by a later open() are not affected.
 */
export function wrapReadable(stream, port) {
  const wrapper = {
    get locked() {
      return stream.locked;
    },
    cancel: (reason) => stream.cancel(reason),
    getReader() {
      const reader = stream.getReader();
      const isStuck = () => port.stuckStream === wrapper;
      return {
        // A read that is already pending when the stream gets stuck hangs as
        // well: it never receives data (nothing is enqueued) and its cancel()
        // never settles, so only releaseLock() ends it.
        read: () =>
          isStuck()
            ? new Promise((_, reject) => reader.closed.catch(reject))
            : reader.read(),
        cancel: (reason) =>
          isStuck() ? new Promise(() => {}) : reader.cancel(reason),
        releaseLock: () => reader.releaseLock(),
        get closed() {
          return reader.closed;
        },
      };
    },
  };
  return wrapper;
}

/**
 * Mock Web Serial port. Every open() creates fresh streams, like the browser.
 * - stuckStream: the readable whose reader hangs (see wrapReadable)
 * - closeFailsOnce: the next close() fails once (driver busy)
 */
export function createMockPort({
  usbVendorId = 0x10c4,
  usbProductId = 0xea60,
} = {}) {
  // A real SerialPort is an EventTarget and dispatches "disconnect" when the
  // USB device drops off the bus.
  const port = Object.assign(new EventTarget(), {
    readable: null,
    writable: null,
    controller: null,
    stuckStream: null,
    closeFailsOnce: false,
    opens: 0,
    signals: [],
    // Called with every setSignals() call; lets a test react to a reset
    onSignals: null,
    getInfo: () => ({ usbVendorId, usbProductId }),
    async setSignals(signals) {
      port.signals.push({ ...signals, t: Date.now() });
      port.onSignals?.(signals);
    },
    async open() {
      if (port.readable) throw namedError("InvalidStateError", "already open");
      port.opens++;
      port.readable = wrapReadable(
        new ReadableStream({
          start: (controller) => {
            port.controller = controller;
          },
        }),
        port,
      );
      port.writable = new WritableStream({ write() {} });
    },
    async close() {
      if (!port.readable) throw namedError("InvalidStateError", "not open");
      if (port.readable.locked) throw new TypeError("readable is locked");
      if (port.closeFailsOnce) {
        port.closeFailsOnce = false;
        throw namedError("NetworkError", "driver busy");
      }
      port.readable = null;
      port.writable = null;
    },
  });
  return port;
}

export const silentLogger = { log() {}, debug() {}, error() {} };

/** Open the mock port and start a read loop, as connect()/initialize() do. */
export async function startLoader(portOptions) {
  const port = createMockPort(portOptions);
  await port.open();
  const loader = new ESPLoader(port, silentLogger);
  loader.__inputBuffer = [];
  loader.__inputBufferReadIndex = 0;
  loader.__totalBytesRead = 0;
  loader.connected = true;
  const events = { disconnect: 0 };
  loader.addEventListener("disconnect", () => events.disconnect++);
  loader.readLoop();
  await sleep(10);
  return { port, loader, events };
}

/** Push bytes into the port and return how many reached the input buffer. */
export async function receive(port, loader, bytes) {
  const before = loader._inputBuffer.length;
  port.controller.enqueue(new Uint8Array(bytes));
  await sleep(10);
  return loader._inputBuffer.length - before;
}

/**
 * Loader whose register reads/writes go to an in-memory register file, so
 * the reset decisions can be observed without a chip. With `usbProductId`
 * the port is an Espressif native USB port (VID 0x303a).
 */
export async function startChip(
  chipName,
  chipFamily,
  { usbProductId, registers, secureDownload = false },
) {
  const ctx = await startLoader(
    usbProductId === undefined
      ? undefined
      : { usbVendorId: 0x303a, usbProductId },
  );
  const { loader } = ctx;
  loader.chipFamily = chipFamily;
  loader.chipName = chipName;

  const mem = new Map(Object.entries(registers ?? {}).map(([k, v]) => [+k, v]));
  const writes = [];
  loader.readRegister = async (addr) => mem.get(addr) ?? 0;
  loader.writeRegister = async (addr, value, mask = 0xffffffff) => {
    writes.push({ addr, value, mask });
    const old = mem.get(addr) ?? 0;
    mem.set(addr, ((old & ~mask) | (value & mask)) >>> 0);
  };
  loader.getSecurityInfo = async () => ({
    flags: secureDownload ? 1 << 2 : 0,
  });
  return { ...ctx, mem, writes };
}

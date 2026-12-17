// Serial read loop recovery tests.
//
// Runs against the built bundle: `npm run build && npm test`.
// Uses a mock SerialPort built on real Web Streams, so the read loop, port
// close/reopen and lock handling run exactly as in the browser.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  namedError,
  receive,
  sleep,
  startLoader,
  wrapReadable,
} from "./helpers/mock-port.mjs";

test("read loop receives data", async () => {
  const { port, loader } = await startLoader();
  assert.equal(await receive(port, loader, [1, 2, 3]), 3);
  await loader.disconnect();
});

test("baud change recovers from a reader whose cancel() hangs", async () => {
  const { port, loader, events } = await startLoader();
  port.stuckStream = port.readable;

  await loader.reconfigurePort(921600);

  assert.equal(port.opens, 2, "port was reopened");
  assert.equal(loader.connected, true);
  assert.equal(
    await receive(port, loader, [4, 5]),
    2,
    "new read loop receives data",
  );
  assert.equal(events.disconnect, 0, "detached loop fired no disconnect");
  await loader.disconnect();
});

test("baud change recovers when closing the port fails once", async () => {
  const { port, loader } = await startLoader();
  port.closeFailsOnce = true;

  await loader.reconfigurePort(115200);

  assert.equal(port.opens, 2, "port was reopened");
  assert.equal(loader.connected, true);
  assert.equal(await receive(port, loader, [6]), 1);
  await loader.disconnect();
});

test("disconnect does not throw with a stuck reader and closes the port", async () => {
  const { port, loader, events } = await startLoader();
  port.stuckStream = port.readable;

  await loader.disconnect();

  assert.equal(loader.connected, false);
  assert.equal(port.readable, null, "port is closed");
  assert.equal(events.disconnect, 1, "exactly one disconnect event");
});

test("a write that never finishes does not block the next session", async () => {
  const { port, loader } = await startLoader();
  // Sink write and abort both hang, like a wedged driver
  port.writable = new WritableStream({
    write: () => new Promise(() => {}),
    abort: () => new Promise(() => {}),
  });
  void loader.writeToStream([1]).catch(() => {});
  const queued = loader.writeToStream([2]).then(
    () => "written",
    () => "dropped",
  );
  await sleep(10);

  await loader.releaseReaderWriter();

  const settled = await Promise.race([
    loader._writeChain.then(
      () => "settled",
      () => "settled",
    ),
    sleep(100).then(() => "pending"),
  ]);
  assert.equal(settled, "settled", "write queue no longer blocks");

  // A new session's writes go through; the queued old write never does
  const written = [];
  port.writable = new WritableStream({ write: (chunk) => written.push(chunk) });
  await loader.writeToStream([3]);
  assert.deepEqual(
    written.map((c) => Array.from(c)),
    [[3]],
  );
  assert.notEqual(
    await Promise.race([queued, sleep(50).then(() => "pending")]),
    "written",
  );
});

test("a stop that times out does not detach a newer read loop", async () => {
  const { port, loader } = await startLoader();
  await loader.stopReadLoop(true);
  // The old reader ends its pending read on cancel(), but cancel() itself
  // never settles
  const inner = new ReadableStream();
  port.readable = {
    get locked() {
      return inner.locked;
    },
    cancel: (r) => inner.cancel(r),
    getReader() {
      const reader = inner.getReader();
      let endRead;
      const ended = new Promise((resolve) => (endRead = resolve));
      return {
        read: () =>
          Promise.race([reader.read(), ended.then(() => ({ done: true }))]),
        cancel: () => {
          endRead();
          return new Promise(() => {});
        },
        releaseLock: () => reader.releaseLock(),
        get closed() {
          return reader.closed;
        },
      };
    },
  };
  loader.readLoop();
  await sleep(10);

  const stopping = loader.stopReadLoop(true);
  await sleep(20);
  // The old loop has ended: a new session starts its own loop
  port.readable = wrapReadable(
    new ReadableStream({
      start: (controller) => {
        port.controller = controller;
      },
    }),
    port,
  );
  loader.connected = true;
  loader.readLoop();
  await stopping;

  assert.equal(await receive(port, loader, [7, 8]), 2, "new loop still runs");
  await loader.disconnect();
});

test("disconnect on an already closed port does not throw", async () => {
  const { loader } = await startLoader();
  await loader.disconnect();
  await loader.disconnect();
  assert.equal(loader.connected, false);
});

test("unplugging the device dispatches disconnect", async () => {
  const { port, loader, events } = await startLoader();

  port.controller.error(namedError("NetworkError", "device lost"));
  await sleep(20);

  assert.equal(events.disconnect, 1);
  assert.equal(loader.connected, false);
});

test("recoverable serial errors keep the read loop running", async () => {
  const { port, loader, events } = await startLoader();
  const firstStream = port.readable;

  // The browser replaces the readable stream after a recoverable error
  port.controller.error(namedError("BufferOverrunError", "overrun"));
  port.readable = wrapReadable(
    new ReadableStream({
      start: (controller) => {
        port.controller = controller;
      },
    }),
    port,
  );
  assert.notEqual(port.readable, firstStream);
  await sleep(20);

  assert.equal(events.disconnect, 0, "no disconnect on recoverable error");
  assert.equal(await receive(port, loader, [7, 8]), 2);
  await loader.disconnect();
});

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
  const { port, loader } = await startLoader();
  port.stuckStream = port.readable;

  await loader.disconnect();

  assert.equal(loader.connected, false);
  assert.equal(port.readable, null, "port is closed");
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

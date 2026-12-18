// connect() / connectWithPort(): ports they open get the 1 MiB receive buffer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, connectWithPort } from "../dist/web/index.js";

function recordingPort({ open = false } = {}) {
  const port = {
    readable: open ? new ReadableStream() : null,
    writable: open ? new WritableStream() : null,
    opens: [],
    async open(options) {
      port.opens.push(options);
      port.readable = new ReadableStream();
      port.writable = new WritableStream();
    },
    getInfo: () => ({}),
  };
  return port;
}

const silentLogger = { log() {}, debug() {}, error() {} };

test("connectWithPort opens a closed port with 115200 baud and 1 MiB buffer", async () => {
  const port = recordingPort();
  await connectWithPort(port, silentLogger);
  assert.deepEqual(port.opens, [{ baudRate: 115200, bufferSize: 1024 * 1024 }]);
});

test("connectWithPort keeps an already open port", async () => {
  const port = recordingPort({ open: true });
  await connectWithPort(port, silentLogger);
  assert.equal(port.opens.length, 0);
});

test("connect opens the selected port with 115200 baud and 1 MiB buffer", async () => {
  const port = recordingPort();
  globalThis.requestSerialPort = async () => port;
  try {
    await connect(silentLogger);
  } finally {
    delete globalThis.requestSerialPort;
  }
  assert.deepEqual(port.opens, [{ baudRate: 115200, bufferSize: 1024 * 1024 }]);
});

test("connect keeps a port the custom provider returns already open", async () => {
  const port = recordingPort({ open: true });
  globalThis.requestSerialPort = async () => port;
  try {
    await connect(silentLogger);
  } finally {
    delete globalThis.requestSerialPort;
  }
  assert.equal(port.opens.length, 0);
});

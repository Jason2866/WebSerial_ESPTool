// md5() used to verify flash read chunks, against Node's crypto.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { md5 } from "../dist/md5.js";

const hex = (bytes) => Buffer.from(bytes).toString("hex");

test("RFC 1321 test vectors", () => {
  const vectors = [
    ["", "d41d8cd98f00b204e9800998ecf8427e"],
    ["a", "0cc175b9c0f1b6a831c399e269772661"],
    ["abc", "900150983cd24fb0d6963f7d28e17f72"],
    ["message digest", "f96b697d7cb7938d525a2f31aaf161d0"],
  ];
  for (const [text, digest] of vectors) {
    assert.equal(hex(md5(new TextEncoder().encode(text))), digest, text);
  }
});

test("padding boundaries and chunk sizes match node:crypto", () => {
  for (const size of [55, 56, 57, 63, 64, 65, 119, 120, 4095, 4096, 65536]) {
    const data = new Uint8Array(size).map((_, i) => (i * 31 + 7) & 0xff);
    assert.equal(
      hex(md5(data)),
      createHash("md5").update(data).digest("hex"),
      `${size} bytes`,
    );
  }
});

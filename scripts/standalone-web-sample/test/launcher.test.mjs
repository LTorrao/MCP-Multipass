// Copyright contributors to the MCP Multipass project (Apache 2.0).

import assert from "node:assert/strict";
import { test } from "node:test";
import { MAC_LAUNCHER_TEXT } from "../build.mjs";

test("WebSample.command only changes directory and execs with browser opt-in and forwarded args", () => {
  // Check the emitted text without ever running it. The forwarded args include
  // --no-open, which the web sample already gives priority over --open.
  assert.equal(MAC_LAUNCHER_TEXT, [
    "#!/bin/bash",
    'cd "$(dirname "$0")" || exit 1',
    'exec ./WebSample --open "$@"',
    "",
  ].join("\n"));
});

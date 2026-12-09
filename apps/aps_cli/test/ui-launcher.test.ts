import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the packaged UI launcher keeps remote bindings read-only even with a writable environment", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "aps-ui-launcher-"));
  try {
    for (const folder of [
      "bin",
      "dist/ui/.next",
      "node_modules/next/dist/bin",
      "studio/config",
    ])
      mkdirSync(path.join(directory, folder), { recursive: true });
    writeFileSync(path.join(directory, "package.json"), '{"type":"module"}');
    writeFileSync(
      path.join(directory, "node_modules/next/package.json"),
      '{"name":"next"}',
    );
    writeFileSync(
      path.join(directory, "node_modules/next/dist/bin/next.js"),
      "console.log(JSON.stringify({ readOnly: process.env.APS_UI_READ_ONLY, root: process.env.APS_STUDIO_ROOT }));",
    );
    writeFileSync(path.join(directory, "dist/ui/.next/BUILD_ID"), "test");
    writeFileSync(
      path.join(directory, "studio/config/studio.yaml"),
      "name: Test",
    );
    const launcher = path.join(directory, "bin/aps-ui.js");
    copyFileSync(
      fileURLToPath(new URL("../bin/aps-ui.js", import.meta.url)),
      launcher,
    );
    for (const [hostname, configured, expected] of [
      ["127.0.0.1", "0", "0"],
      ["localhost", "1", "1"],
      ["0.0.0.0", "0", "1"],
      ["::", "0", "1"],
    ]) {
      const result = spawnSync(
        process.execPath,
        [
          launcher,
          "--root",
          path.join(directory, "studio"),
          "--hostname",
          hostname,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, APS_UI_READ_ONLY: configured },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      const launched = JSON.parse(result.stdout.trim());
      assert.equal(launched.readOnly, expected);
      assert.equal(launched.root, path.join(directory, "studio"));
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

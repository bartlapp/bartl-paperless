// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const section = readme
  .split("\n### Observe a backup request\n")[1]
  ?.split("\n### ")[0];
const blocks = [...(section ?? "").matchAll(/```bash\n([\s\S]*?)```/g)];
assert.equal(blocks.length, 1, "one copy-paste observation block");
const snippet = blocks[0][1];

const request = "manual-fixture";
const snapshotID = "a".repeat(64);
const prior = '{"receipt":"prior successful request"}\n';
const previousStatus = '{"observation":"previous request"}\n';
const terminal = (backup = {}) => ({
  type: "MODIFIED",
  object: {
    metadata: { uid: "fixture" },
    status: { backup: { request, phase: "Published", snapshotID, ...backup } },
  },
});
const published = terminal();
const failed = terminal({ phase: "Failed", error: "Synthetic backup failure" });

// Only the two documented reads are allowed. A quiet watch keeps stdout open
// indefinitely after its last event, without sleeping in an extra child.
const fakeKubectl = `
import assert from 'node:assert/strict';
import { writeFileSync, writeSync } from 'node:fs';
const args = process.argv.slice(2);
const scope = ['--context', 'fixture-context'];
const target = ['-n', 'fixture-namespace'];
const resource = 'paperlessapplication/paperless';
const plan = JSON.parse(process.env.FIXTURE_PLAN);
if (args.includes('wait')) {
  assert.deepEqual(args, [...scope, ...target, 'wait', resource,
    '--for=jsonpath={.status.backup.request}=' + process.env.REQUEST, '--timeout=10m']);
  process.exit(plan.waitExit ?? 0);
}
assert.deepEqual(args, [...scope, '--request-timeout=6h', ...target,
  'get', resource, '--watch', '--output-watch-events', '-o', 'json']);
writeFileSync(process.env.WATCH_PID, String(process.pid));
if (plan.raw) writeSync(1, plan.raw);
for (const event of plan.events ?? []) writeSync(1, JSON.stringify(event, null, 2) + '\\n');
if (plan.quiet) setInterval(() => {}, 60000);
else process.exit(plan.watchExit ?? 0);
`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "paperless-observe-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const install = join(root, "retained deployment");
  mkdirSync(install);
  writeFileSync(join(install, "backup-result.json"), prior);
  writeFileSync(join(install, "backup-status.json"), previousStatus);
  let sequence = 0;
  const mock = join(root, "fixture.mjs");
  writeFileSync(mock, fakeKubectl);
  writeFileSync(
    join(root, "kubectl"),
    '#!/bin/sh\nexec "$FIXTURE_NODE" "$FIXTURE_SCRIPT" "$@"\n',
    { mode: 0o700 },
  );
  const receipt = () =>
    readFileSync(join(install, "backup-result.json"), "utf8");
  const status = () =>
    readFileSync(join(install, "backup-status.json"), "utf8");
  function run(plan) {
    const pidFile = join(root, `watch-${sequence++}.pid`);
    const started = performance.now();
    // Let a finite producer exit before parsing its terminal event, to test
    // a known watch-process failure without racing the observer's own signal.
    const drain = plan.drain
      ? 'jq() { local stream; stream=$(cat); command jq "$@" <<<"$stream"; }\n'
      : "";
    const child = spawn(
      "bash",
      ["-c", `set -euo pipefail\numask 077\n${drain}${snippet}`],
      {
        cwd: root,
        env: {
          PATH: `${root}:${process.env.PATH}`,
          REQUEST: request,
          KUBE_CONTEXT: "fixture-context",
          NS: "fixture-namespace",
          INSTALL_DIR: install,
          FIXTURE_NODE: process.execPath,
          FIXTURE_SCRIPT: mock,
          FIXTURE_PLAN: JSON.stringify(plan),
          WATCH_PID: pidFile,
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let timedOut = false;
    function signal(name) {
      try {
        process.kill(-child.pid, name);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    let stderr = "";
    child.stdout.resume();
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      signal("SIGKILL");
    }, 3000);
    const done = new Promise((resolve, reject) => {
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        resolve({
          code,
          signal,
          stderr,
          timedOut,
          elapsed: Math.round(performance.now() - started),
        });
      });
    });
    return { done, pidFile, signal };
  }
  const clean = () =>
    assert.deepEqual(readdirSync(install).sort(), [
      "backup-result.json",
      "backup-status.json",
    ]);
  return { receipt, status, run, clean };
}

function returned(result) {
  assert.equal(
    result.timedOut,
    false,
    `observation still running after ${result.elapsed} ms: ${result.stderr}`,
  );
  assert.equal(result.signal, null, result.stderr);
}

function reaped(pidFile) {
  const pid = Number(readFileSync(pidFile, "utf8"));
  assert.throws(
    () => process.kill(pid, 0),
    { code: "ESRCH" },
    `watch ${pid} still running`,
  );
}

test("one complete Published event on a quiet stream returns and reaps kubectl", async (t) => {
  const f = fixture(t);
  const watch = f.run({ events: [published], quiet: true });
  const result = await watch.done;
  returned(result);
  t.diagnostic(`quiet watch returned in ${result.elapsed} ms`);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(f.receipt()), published.object);
  assert.equal(f.receipt(), f.status());
  reaped(watch.pidFile);
  f.clean();
});

test("only the exact request and a terminal phase can replace the prior receipt", async (t) => {
  const f = fixture(t);
  const result = await f.run({
    events: [
      terminal({ request: request + "-scheduled" }),
      terminal({ phase: "Uploading" }),
      published,
    ],
  }).done;
  returned(result);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(f.receipt()), published.object);
  assert.equal(f.receipt(), f.status());
  f.clean();
});

test("matching Failed is retained for diagnosis without replacing the prior receipt", async (t) => {
  const f = fixture(t);
  const watch = f.run({ events: [failed], quiet: true });
  const result = await watch.done;
  returned(result);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Synthetic backup failure/);
  assert.deepEqual(JSON.parse(f.status()), failed.object);
  assert.equal(f.receipt(), prior);
  reaped(watch.pidFile);
  f.clean();
});

test("unusable observations do not replace either retained file", async (t) => {
  for (const [name, plan, diagnostic] of [
    ["registration wait fails", { waitExit: 1 }, /was not observed/],
    ["empty watch", {}, /did not produce a usable terminal observation/],
    [
      "wrong request",
      { events: [terminal({ request: request + "-scheduled" })] },
      /did not produce a usable terminal observation/,
    ],
    [
      "nonterminal request",
      { events: [terminal({ phase: "Uploading" })] },
      /did not produce a usable terminal observation/,
    ],
    [
      "kubectl failure",
      { watchExit: 27 },
      /did not produce a usable terminal observation/,
    ],
    [
      "kubectl failure after a terminal event",
      { events: [published], watchExit: 27, drain: true },
      /did not produce a usable terminal observation/,
    ],
    [
      "malformed JSON on a live watch",
      { raw: "not-json\n", quiet: true },
      /did not produce a usable terminal observation/,
    ],
    [
      "Kubernetes ERROR event on a live watch",
      {
        events: [
          { type: "ERROR", object: { message: "resource version expired" } },
        ],
        quiet: true,
      },
      /resource version expired/,
    ],
  ]) {
    await t.test(name, async (t) => {
      const f = fixture(t);
      const watch = f.run(plan);
      const result = await watch.done;
      returned(result);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, diagnostic);
      assert.equal(f.receipt(), prior);
      assert.equal(f.status(), previousStatus);
      if (plan.waitExit) assert.equal(existsSync(watch.pidFile), false);
      else reaped(watch.pidFile);
      f.clean();
    });
  }
});

test("invalid Published snapshot IDs leave a diagnosis, not a new receipt", async (t) => {
  for (const bad of [
    null,
    12,
    "a".repeat(63),
    "F".repeat(64),
    snapshotID + "\nextra",
  ]) {
    await t.test(JSON.stringify(bad), async (t) => {
      const f = fixture(t);
      const invalid = terminal({ snapshotID: bad });
      const result = await f.run({ events: [invalid] }).done;
      returned(result);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /invalid snapshot ID/);
      assert.deepEqual(JSON.parse(f.status()), invalid.object);
      assert.equal(f.receipt(), prior);
      f.clean();
    });
  }
});

test("another observer cannot write the same receipts; interruption reaps the active watch", async (t) => {
  const f = fixture(t);
  const active = f.run({ quiet: true });
  try {
    for (let i = 0; i < 100 && !existsSync(active.pidFile); i++)
      await delay(10);
    assert.ok(existsSync(active.pidFile), "first watch did not start");
    const other = f.run({ events: [published] });
    const result = await other.done;
    returned(result);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /observation lock/);
    assert.equal(existsSync(other.pidFile), false);
    assert.equal(f.receipt(), prior);
    assert.equal(f.status(), previousStatus);
  } finally {
    active.signal("SIGTERM");
    const result = await active.done;
    assert.equal(result.timedOut, false, result.stderr);
    assert.ok(
      result.signal === "SIGTERM" || result.code === 143,
      result.stderr,
    );
  }
  reaped(active.pidFile);
  f.clean();
});

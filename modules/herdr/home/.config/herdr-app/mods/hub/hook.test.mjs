// node --test: the Stop hook (herdr-turn.sh) run for real, with stub commands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";

// The Stop hook for real: `hc`, `herdr-app` and `terminal-notifier` are stubs that note what they get.
function hook(labels) {
  const dir = fs.mkdtempSync(`${tmpdir()}/hub-hook-test-`);
  try {
    const stub = (name, body) => fs.writeFileSync(`${dir}/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("hc", `[ "$1" = get ] && cat "${dir}/get.json"; exit 0`);
    stub("herdr-app", `case $1 in status) echo '{"agent":"t1"}';; ls) echo '{"spaces":[{"id":"sp1","name":"my space"}]}';; esac`);
    stub("terminal-notifier", `printf '%s\\n' "$@" >"${dir}/sent"`);
    fs.writeFileSync(`${dir}/get.json`, JSON.stringify({ labels }));
    const script = new URL("../../../../../../agents/home/.config/claude/hooks/herdr-turn.sh", import.meta.url).pathname;
    const r = spawnSync("sh", [script, "blocked"], { input: JSON.stringify({ message: "Bash?" }), encoding: "utf8",
      env: { HOME: dir, HC_TERMINAL_ID: "t5", PATH: `${dir}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    const sent = fs.readFileSync(`${dir}/sent`, "utf8").split("\n");
    const after = (flag) => sent[sent.indexOf(flag) + 1];
    return [after("-title"), after("-execute").replace(/^\S+ /, "")];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("Stop hook: a board session is named by its kind and the click peeks; a space's agent is focused", () => {
  const peek = `do terminal.peek '{"terminal":"t5"}'`;
  assert.deepEqual(hook({ "hub.session": "triage" }), ["Triage", peek]);
  assert.deepEqual(hook({ "hub.session": "spec", "hub.task": "t-7" }), ["Spec t-7", peek]);
  assert.deepEqual(hook({ "hub.session": "hub" }), ["Hub", peek]);
  assert.deepEqual(hook({ "herdr.space": "sp1" }), ["my space", `do agent.focus '{"terminal":"t5"}'`]);
});

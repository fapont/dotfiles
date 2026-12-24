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

const script = new URL("../../../../../../agents/home/.config/claude/hooks/herdr-turn.sh", import.meta.url).pathname;

// `stop` with a stub astern that notes its arguments and stdin. `hang`: it then never answers.
async function stop(message, env = {}, { hang = false, exit = 0 } = {}) {
  const dir = fs.mkdtempSync(`${tmpdir()}/hub-report-test-`);
  try {
    const stub = (name, body) => fs.writeFileSync(`${dir}/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("astern", `{ echo "$*"; cat; } >"${dir}/tmp"; mv "${dir}/tmp" "${dir}/report"; ${hang ? "exec sleep 5" : `exit ${exit}`}`);
    for (const name of ["hc", "herdr-app", "terminal-notifier"]) stub(name, `echo x >>"${dir}/herdr"`);
    const at = Date.now();
    const r = spawnSync("sh", [script, "stop"], { input: JSON.stringify({ last_assistant_message: message, session_id: "s-1" }),
      encoding: "utf8", env: { HOME: dir, PATH: `${dir}:${process.env.PATH}`, ASTERN_TASK: "t-1", ...env } });
    const took = Date.now() - at;
    // Sent in the background, up to 400 ms after the start on macOS. With no report, all of the wait passes.
    for (let i = 0; i < 200 && !fs.existsSync(`${dir}/report`); i++) await new Promise((done) => setTimeout(done, 10));
    const report = fs.existsSync(`${dir}/report`) ? fs.readFileSync(`${dir}/report`, "utf8") : null;
    return { status: r.status, out: r.stdout + r.stderr, took, report, herdr: fs.existsSync(`${dir}/herdr`) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const HANDOFF = "**Done**: it.\n**Proof**: tests pass.";

test("Stop hook: a handoff is recorded as the task's report, in Herdr or not", async () => {
  const outside = await stop(HANDOFF);
  assert.deepEqual([outside.status, outside.out, outside.herdr], [0, "", false]);
  assert.equal(outside.report, `report --author=claude:s-1\n${HANDOFF}\n`);
  assert.ok((await stop(HANDOFF, { HC_TERMINAL_ID: "t5" })).report);
  for (const message of ["Done: it\nProof: seen", "- **Done:** it\n- **Proof:** seen", "> 1. Done : it\n> 2. Proof : seen", "## Done\n\n- it\n\n## Proof\n\n- seen"])
    assert.ok((await stop(message)).report, message);
});

test("Stop hook: no report for another turn, nor outside a task's own session", async () => {
  const cases = [["I am done: the proof: none", {}], ["**Done**: it.", {}], ["Done with it.\nProof that it works is missing.", {}],
    [HANDOFF, { ASTERN_TASK: "" }], [HANDOFF, { ASTERN_RUN: "r-1" }], [HANDOFF, { ASTERN_DEFINING: "t-1" }]];
  await Promise.all(cases.map(async ([message, env]) =>
    assert.equal((await stop(message, env)).report, null, `${message} ${JSON.stringify(env)}`)));
});

test("Stop hook: an astern that hangs or has no report neither holds nor fails the turn", async () => {
  const hung = await stop(HANDOFF, {}, { hang: true });
  assert.ok(hung.took < 2000, `${hung.took} ms`);
  const old = await stop(HANDOFF, {}, { exit: 2 });
  assert.deepEqual([hung.status, old.status, old.out], [0, 0, ""]);
});

test("start hook: the session is named on its terminal, silently, and only in the app", () => {
  const dir = fs.mkdtempSync(`${tmpdir()}/hub-start-test-`);
  try {
    fs.writeFileSync(`${dir}/hc`, `#!/bin/sh\necho "$*" | tee -a "${dir}/hc.log"; exit 1\n`, { mode: 0o755 });
    for (const env of [{ HC_TERMINAL_ID: "t5" }, { HERDR_ENV: "1" }, {}]) {
      const r = spawnSync("sh", [script, "start"], { input: JSON.stringify({ session_id: "s-1" }), encoding: "utf8",
        env: { HOME: dir, PATH: `${dir}:${process.env.PATH}`, ...env } });
      assert.deepEqual([r.status, r.stdout + r.stderr], [0, ""]);
    }
    assert.equal(fs.readFileSync(`${dir}/hc.log`, "utf8"), "label t5 claude.session=s-1\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Stop hook: a board session is named by its kind and the click peeks; a space's agent is focused", () => {
  const peek = `do terminal.peek '{"terminal":"t5"}'`;
  assert.deepEqual(hook({ "hub.session": "triage" }), ["Triage", peek]);
  assert.deepEqual(hook({ "hub.session": "spec", "hub.task": "t-7" }), ["Spec t-7", peek]);
  assert.deepEqual(hook({ "hub.session": "lessons", "hub.task": "t-7" }), ["Lessons t-7", peek]);
  assert.deepEqual(hook({ "hub.session": "hub" }), ["Hub", peek]);
  assert.deepEqual(hook({ "herdr.space": "sp1" }), ["my space", `do agent.focus '{"terminal":"t5"}'`]);
});

# Hub — Herdr app mod

The `/hub` cockpit inside the Herdr app: my spaces and agents, my hub tasks, my PRs, and routines that run on their own.
It reads the tasks from the `astern` CLI (written by the `hub` skill, and by the mod when a task is added from the board), `~/.hub/routines.yaml` and GitHub (`gh`), and drives terminals through herdr-core (`hc`).

Layout: `layouts/hub.json`. Linked into `~/.config/herdr-app` by the `herdr` dotfile group (`modules/herdr/mise.herdr.toml`).

## Sidebar

- **Rail**: `Queue` · `Tasks` · `Routines` · `Work` (back to the terminals). Badges: what waits on me (red when something is urgent), open tasks, routines whose last run failed.
- **Spaces**: every Herdr space as a top-level row (click to switch to it), its agents under it with their status, PR (`#123 +40 -3`, approved) and how long ago they changed.
- **Needs you**: an agent blocked on a permission (`✋`), stuck (`⛔`) or whose turn ended on a question (`?`) shows in red, with a red count on its space and in the heading. Hovering its row opens a card beside it: the question, Claude's own dialog choices (click one), a reply box when it asked a question, and `✕` to dismiss it until its state changes.
- **Status bar**: need you · working · done · idle.
- **Dock badge**: how many agents need me.

## Queue page (`⌘⌥1`)

Everything that waits on me, in one list, most urgent first and oldest first within each kind, to clear in one sitting
instead of touring the spaces:

1. **Blocked on a permission** (`✋`)
2. **Stuck** (`⛔`): the agent's handoff has a `⛔` line saying what blocks it
3. **Questions** (`?`): its turn ended on a question
4. **Decisions** (`◇`): every open `astern ask`, answered in place: a button per option, ticked lines and Send for several,
   a typed answer when it takes one, Dismiss to withdraw (the repo question of a new task, below, has none). **Failed runs** (`⚠`) of a closed task come before (Closing a task)
5. **Ready to merge**: my approved, green PRs (Merge, two clicks)
6. **To review** (`✎`): tasks still captured whose brief is written: **Ready**, **Start** (ready, then Starting a task), **Edit** (the brief in `$EDITOR`, saved on exit; when it can't be, or the brief changed meanwhile, the tab keeps your text and says where; the tab closes by itself); click to read it
7. **Finished, not seen yet** (`✓`): Herdr's "done", which turns "idle" once I look at the agent

The agents of the spaces and the board sessions (Board sessions) are in it alike.

An agent with an open question of its own (Questions of an agent) has no `?` nor `✓` row: the decision stands for it.

A row shows the space, the gist (the question, the `⛔` line, else the handoff's **Done** line), and how long it waits;
click it to unfold the agent's **handoff**: all it said when its turn ended. Open goes to the agent, `✕` drops it until
its state changes. `⌘J` walks the queue's agents in this order.

Handoffs: the Claude Stop hook (`modules/agents/.../hooks/herdr-turn.sh`) saves the turn's last message to
`~/.hub/handoffs/<terminal>.md` and labels the terminal (`hub.ask`: `⛔ …` / `❓ …` / `✓ finished`, `hub.handoff`: when).
`AGENTS.md` asks agents to end a hand-back with **Done** / **Proof** / **You decide** / `⛔`. Only what needs me notifies
at once; a finished turn waits in the Queue silently.

## Questions of an agent

A task's session asks with `astern ask` when it needs a decision (astern tells it to, at session start). The decision
waits in the Queue, and my answer, given on the board, is typed in the agent's terminal as one line: `Answer to <id>,
already recorded on the task (<question>): <answer>`.

- To the terminal of the session that asked (its `claude.session` label, set when the session starts), else to the task's agent.
- Never at a permission prompt, which the line would answer: kept, and sent once the agent is not blocked (checked every 5 s).
- No live agent: a toast says the answer is kept on the task. Dismiss sends nothing, nor does `astern answer` in a terminal.
- The board's own questions (`repo`, `keep`, `close-ticket`) wake nobody.
- While it is open, the agent has no `?` nor `✓` row (`✋` and `⛔` stay). The decision counts in "need you" and in the
  Dock badge, and `⌘J` goes to the agent that asked.

A turn that ends on a handoff (a **Done** and a **Proof** label) is recorded on the task by the Stop hook (`astern
report`), in Herdr or not. The report, and the instruction to ask, need astern 0.0.9: an older one works as before.
Sessions may run `astern ask`, `withdraw` and `decisions` without asking.

## What the board records

With astern 0.0.10 (`astern record`), the board hands astern the facts it sees; an older one records nothing and says
nothing. Figures and names only: no message, comment, title or check name.

- **Wakes**: each time the board types its own words to a task's agent, so that the turn does not read as mine. Recorded
  as the message is typed, with why: `CI red`, `CI green`, `changes requested`, `review comments`, `conflicts`,
  `answer d-012`, or `review` (my diff comments). That covers PR watch, a PR card's button, an answer, and the right
  panel's review comments and diff review. A sidebar reply and `/hub …` commands are mine: no wake. A record that fails
  is dropped, and never holds the message.
- **Pull request steps** of the PRs of open and recently done tasks, with GitHub's own dates, so what happened while
  the board was closed is recorded too: `opened`, `ready` (only for a PR opened as a draft), `changes_requested`,
  `approved`, `merged`, `closed` (without merging), `ci_failed` (when the first check of the head commit failed). Asked
  of GitHub at a refresh, 5 PRs at most, only for one whose `updatedAt` or CI state changed since it was recorded
  (shared state `hub.recorded`). astern keeps the same step and date once.

## Tasks page

The hub tasks (`astern list --all --json`) as a Kanban: Captured · Ready · In progress · Review · Merged · On hold (· Done).
Review and Merged come from the PRs; astern has no such status. A warning shows when astern is missing or fails.

- A PR belongs to a task by a `pr` link, its branch, or one of its Jira keys in its title or branch. A key matches
  whole, in any case: `AB-1` is in `feat/ab-1_x`, not in `AB-12` or `XAB-1`.
- A card moves on with its PRs: all out of draft → Review, all merged → Merged.
- Per card: its Jira keys (links), its PRs with their state, and the next action — Open (its agent), Start (Starting a task), Spec, Resume, Hold, Done (Closing a task) / Drop (Dropping a task), and its cost once measured.
- Filter field, and a field that adds a task (below). Triage and Show done buttons.

## Adding a task

A line, a ticket key, a Slack link or a pull request in the board's field: the mod runs `astern add` itself, so the card
is in Captured at once. A reference already held says which task holds it, closed or not, and nothing else happens.

Then `astern define <id>` writes its title, brief, repo and branch in the background, any number side by side. The card
says `defining…`, or `definition failed` with **Try again** (log: `astern show <id> --json`, `.definition.log`). A
captured card with no definition (never asked, or it could not start) has **Define**. Both write over the
brief: a task that has one takes a second click (`Replace the brief?`). It runs from `zsh -lic` in `~`, under
`fnox exec` when there is one, so the agent has my credentials.

A task defined without a repo gets a question (`astern ask --key repo`): the likely folders of `~/Doctolib` (named in
its title, brief or links, else used by other tasks), `no repo`, or another folder typed in the unfolded row. The mod
links the answer, from the Queue or from `astern answer`, whatever the task has moved on to. Only the name of a folder
that exists is taken. A definition that wrote `owner/name` is corrected first: `doctolib/kube` becomes `kube`, another
owner's is removed, then the question asked if none is left. A question whose task got a repo elsewhere, or was closed, is withdrawn.

The agent is `claude`, or the `define_claude` key of `~/.hub/state.yaml` (astern's `ASTERN_CLAUDE`, split on spaces, so
no rule with a space in it):

```yaml
define_claude: claude --model haiku --allowedTools WebFetch mcp__<server>__<read_tool>
```

Give it read tools only: the tracker's and Slack's get/search ones, named as `/mcp` lists them in a Claude session.
astern lets the agent write its own task and nothing else, but what my Claude settings allow stays allowed.

It needs astern 0.0.4: an older one still lists and adds, and says so. After an update, the board finds the new
version by itself: at the next refresh when the old one fails, within 5 minutes otherwise.

## Starting a task

**Start** (a `ready` card, or a brief to review in the Queue) is done by the board, with no agent in between; several run
side by side, and a second click on the same task does nothing. In order:

1. the task is read again: still `ready`, with a brief;
2. with a repo (the first one), its worktree, in a `zsh -lic` of its own: `wt-clone` when `~/Doctolib/<repo>` is missing,
   `git fetch`, then `wt switch`, `--create` for a branch nowhere yet. The branch is the task's `branch` link, else
   `<ticket key or task id>-<slug of the title>`. Without a repo: `~/.hub/work`, no git
   (Claude Code asks to trust it once; in `~` it asks at each session);
3. the brief's `## When done` is added or replaced, with the text of the skill's `when-done.md`;
4. a space in that folder, its session `astern exec <id> -- fnox exec -- <start_claude> <brief>` (fnox when there is one);
5. the `session:herdr:` and `branch` links, then `in_progress`. A step that fails leaves the task `ready`, the links and
   the space undone, and a row in the Queue with **Run again**. A worktree or a brief already written stays;
6. with a ticket, a run `start-ticket` moves it to "En cours" (`close_ticket_tool`). No tool, or a failure: a row in the
   Queue, the task stays started.

The `## Story context` block is not refreshed (`/hub start` in a session does).

`start_claude`, in `~/.hub/state.yaml`, is the session's command (default `claude`), split on spaces, the brief its last
argument. The board still only sees Claude Code sessions as a task's agent.

```yaml
start_claude: claude --model opus
```

## Dropping a task

**Drop** (a card not started), twice, with an optional one-line reason typed between the two clicks: `astern move <id>
dropped` at once, then the ticket question of Closing a task, worded `The task was dropped. Move KEY to Done?`: the
run's one tool can only make that transition, so for "won't do" answer no, or drop with `/hub drop` in a session.

With an astern older than 0.0.4, Start and Drop send `/hub …` to the hub session.

## Closing a task

**Done** (a card, or the PRs panel), twice. The first click checks what closing leaves behind and says it on the button
(`Done? open PR, uncommitted`); the second concludes the task (`astern move`) and closes its space. No agent is waited
for, and if the move fails the space stays. Then, in the background:

- when the task holds lessons (`astern learn`, recorded along the way by any of its sessions), the board asks them at
  once (`--key keep`), to tick in the Queue, with no agent: the newest 20, and the row says how many are left out;
- else a run `close` (`astern run`, in a herdr-core terminal with no space). Its script puts in a private folder
  `brief.json`, `prs.json` (`gh pr view` of the task's pull requests) and an extract of the session's transcript; the
  agent reads them, with no shell, and replies 3 to 7 lessons, which the script checks and asks (`--key keep`);
- the board itself asks `Close KEY?` (`--key close-ticket`) when the task has its own ticket, no other open task holds it
  and no PR of the task is open (mine, or linked to it with a `pr` link). While GitHub or astern does not answer, it says
  so and tries again at each refresh.

Unfolded, a `keep` question (from either) takes a lesson of my own: Enter records it (`astern learn`), withdraws the
question and asks it again with it, ticked; the other ticks stay. A lesson astern refuses (too long) stays in the field.
Under it, the task's last report, else its brief. **Explain** opens a board session that reads the task, its pull
requests and the transcripts its lessons come from, says for each what happened and whether to keep it, then takes my
questions; I still tick and send on the board.
While astern fails to give the lessons or to take the question, the board says so and tries again at each refresh.
Lessons need astern 0.0.6: with an older one Done starts `close` as before, and there is no field. Sessions may run
`astern learn` without asking (`modules/agents/claude/settings.d/10-permissions.json`).

An answer, given in the Queue or with `astern answer`, starts its run once (`~/.hub/claims/`): `yes` moves the ticket,
the lessons ticked are written to the knowledge base. Everything is checked again first (task still closed, answer still
there, ticket not shared, no PR open), and an answer given by an agent (`claude:…`) starts nothing. astern records who
answered without proving it, so that stops a slip, not an agent set on passing for me. A run that failed or was
interrupted stays in the Queue with its last line and **Run again** (the task stays closed; unfold it to copy the
lessons). The rail says how many runs are going (`Queue · ↻2`).

With an astern older than 0.0.4, Done sends `/hub done` to the hub session, which `/hub done <id>` in a session still is.

Settings, in `~/.hub/state.yaml`, all optional but `close_ticket_tool` and `keep_project`:

```yaml
agent: claude --model haiku                      # every background run (define_claude wins for definitions); no permission flags
close_ticket_tool: mcp__<server>__transitionJiraIssue   # without it, a "yes" and a start's ticket show as failed
keep_project: <project>                          # of the knowledge base; without it, `keep` shows as failed
keep_tools: mcp__personnal-coding__basic_memory-bm_write mcp__personnal-coding__basic_memory-bm_search   # the default
```

Only `mcp__<server>__<tool>` names are taken. The runs are `claude -p --permission-mode dontAsk`:

| run | built-in tools | allowed | my settings |
|---|---|---|---|
| `close` | Read | the files of its private folder | not loaded, but the cost hook; no MCP server, no CLAUDE.md |
| `keep` | ToolSearch | `keep_tools` | not loaded, but the cost hook; no CLAUDE.md; the MCP servers of its tools, under `fnox exec` |
| `close-ticket`, `start-ticket` | ToolSearch | `close_ticket_tool` | the same |

Which MCP servers `keep` and `close-ticket` get follows from their tools' names: my own server (`claude mcp add --scope
user`) is handed over alone; a plugin's (`mcp__plugin_…`) comes with that one plugin, its hooks included; a claude.ai
connector (`mcp__claude_ai_…`) comes with my other connectors, whose tools are refused. `ToolSearch` loads
the tools once their server is connected, which can take half a minute. The prompt names the tools, and asks for the
reason of a failure on the last line, the one the Queue shows.

The `close` agent's environment holds what `claude` needs to start, sign in and be measured. Of secrets, what is left
is its own sign-in (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_CUSTOM_HEADERS`),
a proxy URL with its password if it has one, and astern's token in the logs export's address. Other names with `TOKEN`,
`SECRET`, `KEY` or `PASSWORD` are removed (an mTLS client key too), and the agent has no tool to send any of it.

## Right panel (`⌘⌥B`)

For the task shown in the center, an icon rail switches between:

- **Brief**: the task's brief, its hold note and its last **Report** (`astern show <id> --json`), and its **Activity**, from
  `astern timeline <id> --json` (astern 0.0.11; an older one is said to be needed). Read only for that task while
  Activity is shown (each click, then every minute): it slows down with thousands of runs.
  - **Drawing**, on top: one line each for `Me`, `Agent`, `Routines` and `GitHub` over the same columns, scrolling
    sideways. Turns are full bars, waits thin pale ones, runs bars of another color; questions, reports, moves and pull
    request steps are glyphs, and `↯` is a wake by the board. A column's width grows with its duration, at most 120px:
    one cut by that cap says how long it stands for (`14 h`). Every time with a point has a column of its own. The last
    60 entries only; an open turn, wait or run goes up to now.
  - **List**, below, newest first: runs of one name in a row as one, a turn with the wait after it as one (who started
    it, how long, its cost or else its tokens, tool calls and errors), then decisions, moves, lessons, reports, wakes,
    session ends and pull request steps, linked. A run's turns are its run. A run with no end shows as `running`
    or `interrupted`.
- **Review**: its PRs' unresolved review threads and reviews, sent back to its agent as one message.
- **PRs**: its PRs, their CI checks (running, failed, passed), their place in the merge queue (`In merge queue · 2`, red when its queue checks fail), and the action they need (Fix CI, Resolve conflicts, Address review, Mark ready, Merge).
- **Changes**: the agent's diff (local, branch or PR), commented line by line, then sent to the agent as one review.

## Routines page

Commands that run on their own while Herdr is open, declared in `~/.hub/routines.yaml`:

```yaml
- name: fix-ci
  when: on ci-failed              # see "When" below
  repo: [kube, solid-snake]       # optional, with "on …": only these repos
  cwd: ~/Doctolib/{repo}          # default ~; {repo} = the event PR's repo
  run: claude -p "CI failed on $HUB_PR_URL ($HUB_PR_BRANCH): find why and sum it up."
  notify: failed                  # always (default) · failed · never
  paused: false
```

**When**

| `when` | runs |
|---|---|
| `manual` | only with ▷ Run |
| `every 30m`, `every 2h` | at that interval |
| `daily 09:00`, `weekdays 09:00`, `mon,thu 14:00` | at that local time |
| `on ci-failed`, `on ci-passed`, `on changes-requested`, `on review-comments`, `on approved`, `on conflict`, `on merged` | when one of my open PRs changes so (`review-comments`: more unresolved review threads than before) |
| `on review-requested` | when a human asks my review on a new PR |

- `run` is any shell command, run with `zsh -lic`: a script, `claude -p "…"`, `codex exec "…"`, `git pull`…
  An event run gets `$HUB_EVENT $HUB_PR_URL $HUB_PR_REPO $HUB_PR_NUMBER $HUB_PR_BRANCH $HUB_PR_TITLE` (quoted: a PR title can't inject commands),
  and `$HUB_PR_AGENT`: the agent on that PR, which the hub already woke to fix it (empty when none), so a routine can step aside;
  and `$HUB_TASK_ID`: the task the PR belongs to (empty when none).
- The rail checks every 30 s. A slot missed while Herdr was closed runs once when it opens again; a new routine counts from when it is added.
  Events come from the GitHub fetch (every minute), compared with the previous one (kept across restarts); nothing fires when GitHub did not answer.
- A scheduled or manual routine never runs twice at once; event runs may overlap (one per PR).
- Each run is a herdr-core terminal with no space (out of the sidebar), labelled `hub.routine=<name>` and `hub.why=<what started it>`. An interactive command (`claude "…"` without `-p`) never ends: the routine stays running.

**Runs of a task**

A routine started for a PR event whose PR belongs to a task runs under `astern run`, so that `astern log <id>` shows it,
with its cost:

```sh
astern run <id> --name=<routine> --why='<event> <repo>#<n>' -- zsh -lic '<command>'
```

Which task, when several match: an open one before a concluded one (the latest 20; a dropped one never), then the closest
link (`pr` link, branch, the task's own Jira key, a linked key), then the latest touched. Any other routine runs as
before. When astern does not get to start the command (missing, older than 0.0.4, a refusal, silent for 20 s), it runs
plainly, once; whoever creates a marker first runs it, so never twice, whatever the routine's own exit code.

astern finds the hook that measures the cost in `$CLAUDE_CONFIG_DIR`, as my login shell sets it.

Under `astern run` the command has **no terminal** (pipes, and nothing to read on stdin): an interactive `claude "…"`
does not work there, use `claude -p`; tools may drop colours and buffer what they print. A command that ignores the
hangup of Stop outlives it, as astern runs it in a session of its own, and a stopped run can leave its
small `hub-routine.*` folder in the temporary folder. The rail's `↻` does not count these runs.

**The page** (after Cockpit's Routines view)

- Tiles: Running (and how many routines are active), This week (runs per day, ok / failed), Needs a look (unread failures), Next.
- Filter on routines and runs.
- Inbox: finished runs not read yet — status, last output line, age; `✉` marks one read, Mark all read.
- Routines: state, schedule, `N new`, program, a strip of the last runs, next run. `▸` unfolds its runs; a running one opens live.
- Side panel — a run: status, time, duration, exit code, why it ran, the end of its output, Read, Open in terminal, Run, Mark read. A routine: settings, next 3 runs, Run / Stop, Watch, Pause / Resume (edits the YAML with `yq`, keeping comments), Edit.
- **Read**: the whole output in place of the lists, as Markdown when it looks like it, else plain (toggle), selectable.
- **Open in terminal**: the log in `less` in a new tab.
- New routine / Edit open `routines.yaml` in `$EDITOR`. A YAML error shows as a red banner (no routine runs until it is fixed).
- A toast when a run ends (per `notify`), opening the page.

**Logs**

- Every finished run: `~/.hub/routines/runs/<routine>/<date>_<terminal>.log` (the whole output).
- The run log (last 300 runs, with the end of each output and the read mark): shared state `hub.runlog` in `~/.config/herdr-app/shared.json`. A run's log file is removed when it leaves this log.
- The last 5 terminals of each routine stay in herdr-core: `hc ls --all --label hub.routine=<name>`, `hc read <terminal>`.

## Behind the scenes

- **PR watch**: when one of my PRs breaks (CI turns red, changes requested, new unresolved review comments — people or the review bot), or its CI turns green while it is a draft (to mark it ready), the agent on it — its hub task's agent, else any agent whose terminal is on the PR's branch — is told to fix it with the `pr-care` skill, and a toast says so. Agents don't wait for their PR's CI: the hub does, for every PR, as long as it is open.
- **Recap**: back on a task's space after 15 min away, a toast sums up what its agent and PRs did.
- **Links**: ⌘-click on a Jira or GitHub PR link in a terminal goes to the agent of the hub task it belongs to (else the browser).
- **Hub session**: what the palette and the board still send as `/hub …` goes to the `hub` board session (Board sessions), started if none. `/hub …` typed in any session works too.

## Board sessions

Triage, Spec and Explain (lessons) are conversations, each in a session of its own: a herdr-core terminal with **no space** (so not in
Spaces), labelled `hub.session=triage|spec|lessons|hub` (a spec and lessons also `hub.task=<id>`), in `~/.hub/work`. Its command is
`start_claude` of `~/.hub/state.yaml` (default `claude`) from `zsh -lic`, under fnox when there is one, its first prompt
the last argument; a spec runs under `astern exec <id>`, so its cost counts for the task. Explain does not: its task is closed.

- **Triage** (board, palette) sends `/hub triage`; **Spec** (a captured card) `Spec <id> with the hub skill`; `hub` takes
  the palette's status and session, Resume, Hold, and Done, Start and Drop with an old astern.
- One live session per kind, per task for a spec or lessons: the button **peeks** at it over the current tab (closing the peek leaves
  it running), and starts one only when none lives. A live Triage or Spec gets nothing typed by the button.
- It waits in the Queue like any agent (permission, `⛔`, question, finished turn), counts in the badge and status bar,
  and `⌘J` walks it. **Open** peeks, and a finished turn then leaves the Queue. The Stop hook's notification is named
  Triage / Spec `<id>` / Lessons `<id>` / Hub, and its click peeks.
- The Tasks page lists the live ones with **Open** and **End** (two clicks; the Queue row has it too): `hc kill`, then the
  terminal and its handoff are removed. One that ends by itself is removed the same way at the next refresh.
- Peek's **keep** puts it in a tab: it is then an agent of that space.

## Commands and keys

Palette (`⇧⌘P`): Hub: Queue · Tasks · Routines · open Routines · back to work · next agent that needs me · go to the hub session · triage Jira and Slack · open this task's PRs · refresh · toggle the side panel.

Keys (in `~/.config/herdr-app/keys.json`, not in the dotfiles): `⌘⌥1` Queue · `⌘⌥2` Tasks · `⌘⌥9` Work · `⌘J` / `⇧⌘J` next agent in the Queue · `⇧⌘H` hub session · `⌘⌥B` side panel.

## Files

| file | what |
|---|---|
| `main.js` | the view, its copies (`props.view`), data refresh, routine scheduler and events, commands |
| `side.js` | rail, spaces sidebar, needs-you cards, status bar |
| `pages.js` | Queue and Tasks pages |
| `routines.js` | Routines page and reader |
| `panel.js`, `review.js` | right panel |
| `data.js` | data from astern, `~/.hub`, GitHub and herdr-core; actions (adding, defining, starting, dropping, answers, closing); routine runs and run log |
| `logic.js` | pure rules (PR state, schedules, events…), tested by `logic.test.mjs`; `data.test.mjs` tests what closing does, `sessions.test.mjs` the board sessions, `hook.test.mjs` the Stop hook |
| `ui.js`, `link.js` | building blocks, link handler |

Develop: `node --test` (`data.test.mjs` runs `data.js` on a fake `herdr` module), `herdr-app check .`. Saving reloads the mod, but sub-modules can stay stale: switch layout away and back (`herdr-app do layout.switch --name main`, then `hub`).

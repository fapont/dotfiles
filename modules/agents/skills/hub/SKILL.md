---
name: hub
description: "Personal task hub: aggregates Jira tickets, Slack saved-for-later items, PRs and herdr agent sessions; triages new items and launches tasks in Herdr app spaces. Use when the user runs /hub (status, triage, start, add, hold, resume, drop, done) or asks what's on their plate, what to review, or to launch a task."
argument-hint: "[status|triage|start <id>|add <text>|hold <id> [why]|resume <id>|drop <id> [why]|done <id>]"
---

# Hub

One place for every task: Jira tickets assigned to me, Slack messages I saved for later, ad-hoc tasks. New items go through triage, then a task runs as its own Claude session in a space of the Herdr app.

## State: `~/.hub/` (never in the dotfiles repo)

```
~/.hub/tasks.yaml        # the list below
~/.hub/state.yaml        # last_triage (ISO) and last_triage_ts (epoch): Slack cutoff for /hub triage
~/.hub/briefs/<id>.md    # the prompt a task's session starts with
~/.hub/holds/<id>.md     # handoff of an on_hold task, deleted once it resumes
~/.hub/inbox.json        # Jira keys and Slack saved items not triaged yet (see below)
```

Create it on first use: `mkdir -p ~/.hub/briefs && chmod 700 ~/.hub`. Edit `tasks.yaml` with Edit/Write (or `yq -i`), keep it a plain YAML list:

```yaml
- id: t-001                  # t-<n>, next free number
  source: jira               # jira | slack | manual
  ref: MLP-7790              # Jira key, or Slack permalink
  slack_ts: "1793174829.546299"   # Slack only, for dedup
  jira: MLP-7790             # Jira key once one exists (source jira, created, or merged)
  title: Remove messaging-eta stuff
  repo: data-science-infra   # folder under ~/Doctolib, empty if none
  branch: mlp-7790-remove-messaging-eta
  herdr: sp0606af…           # Herdr app space id once started (legacy `w…` = herdr TUI workspace)
  status: ready              # inbox | spec | ready | in_progress | review | on_hold | done | ignored
  waiting_on: Bob's review of the schema   # on_hold only: who or what unblocks it
  merged_into: MLP-7170      # only when merged into another ticket or task (status ignored)
  dropped: no longer needed, infra moved to Keycloak   # only when dropped by /hub drop (status ignored)
  parent: MLP-7301           # optional: Jira key of the parent story/epic; tasks sharing it are siblings
  jira_links: [MLP-8275, MLP-8276]   # optional: other Jira keys this task carries (tickets it created while running); their PRs belong to it too
```

`jira_links` = sub-tickets a running task created for its own work (e.g. a staging and a prod split): they stay in this task, which stays the one place for their PRs; `jira` keeps the task's own key (transitions, "one ticket = one task" apply to it only). A sub-ticket triaged on its own still gets its own task.

`parent` = the Jira parent of a ticket (read it from the `parent` field of the Jira result). One Jira ticket = one task: a sub-ticket is never merged into its parent's task, it gets its own task with `parent` set. The parent story itself may have a task or none (it is just context). The brief of a task with a `parent` carries a `## Story context` block: the parent's key, title and description summary, and its sibling tasks (id, Jira key, title, status, PRs).

`spec` = kept but too vague to start: needs a written spec (goal, context, acceptance criteria) before `ready`. `on_hold` = started, then parked for days on someone or something outside my reach: its session is closed, its handoff waits in `holds/`.

Two boards draw this file, the agents and the PRs live; keep the fields above stable for them: the Herdr app's `hub` layout (mod `modules/herdr/home/.config/herdr-app/mods/hub`, whose buttons send `/hub …` to the Claude of the space named `hub`) and the Claude Code `hub-board` mod (`/hub-board`, `modules/agents/mods/`, which also sees legacy TUI tasks).

The file stores references, not copies: Jira status, PRs and agent state are always read live. Briefs summarize; never copy secrets, tokens or patient data into `~/.hub`.

## Sources

- **Jira**: `searchJiraIssuesUsingJql`, cloudId `doctolib.atlassian.net`, JQL `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`, fields `["summary","status","issuetype","parent"]`. The result is often saved to a file: read it with `jq -r '.issues.nodes[]|[.key,.fields.status.name,.fields.issuetype.name,.fields.parent.key // "",.fields.summary]|@tsv'`.
- **Slack**: `slack_search_public_and_private` with `filters: "is:saved"`, `sort: timestamp`, `response_format: detailed`, `include_context: false`. Not `has:pin`: it returns everyone's pins. Context for triage: `slack_read_thread` when the message has replies, else `slack_read_channel` with `latest=<ts>` and `limit: 10`.
- **PRs**:
  ```bash
  gh search prs --author=@me --state=open --json number,title,repository,url,isDraft --limit 50
  gh search prs --review-requested=@me --state=open --json number,title,repository,url,author --limit 50
  ```
  A PR belongs to a task when its title or branch holds one of the task's Jira keys (`jira`, then `jira_links`) or its branch.
- **Sessions**: `herdr-app ls | jq -c '.spaces[] | {id, name, agents: [.tabs[].terminals[] | select(.app == "claude-code") | {terminal, status}]}'`: match `id` to a task's `herdr`; `status` is `working`, `blocked` (needs me), `done` or `idle`. Per terminal, `hc get <t>` adds `status.msg` (why it is blocked), `foreground.cwd` (the worktree), `labels["hub.ask"]` (the question the turn ended on) and `labels["claude.session"]` (the Claude session id); the labels are set by `hooks/herdr-turn.sh`.

**Legacy herdr TUI**: a task whose `herdr` starts with `w` (not `sp`) still runs in the herdr TUI. For it use the TUI commands instead: `herdr agent list` (`workspace_id`, `agent_status`, `state_labels`, `agent_session.value`), `herdr pane read <ws>:p1 --source recent-unwrapped --lines N`, `herdr agent prompt <ws>:p1 "<text>"`, `herdr workspace focus|close <ws>`. Never start new tasks there.

Fetch the four sources in parallel.

## `/hub` or `/hub status`

Show, most urgent first, one line per item with its link:

1. **Needs me**: agents `blocked` (with `state_labels` text), PRs where my review is requested (people first, bots like renovate grouped on one line).
2. **In progress**: `in_progress` tasks with agent state and their PRs (draft or not).
3. **In review**: `review` tasks and my open PRs not tied to any task.
4. **Ready**: triaged tasks not started.
5. **On hold**: one line, `<id> waiting on <waiting_on>` each; nothing more.
6. **Inbox**: count of Jira keys and Slack `ts` not yet in `tasks.yaml`, with "run `/hub triage`".

Then write those untriaged items to `~/.hub/inbox.json`, for the boards (they cannot call Jira or Slack themselves). Titles and short text only, never secrets or patient data:
```json
{"at": "<date -Iseconds>",
 "jira": [{"key": "MLP-1", "title": "…", "status": "To Do", "url": "https://doctolib.atlassian.net/browse/MLP-1"}],
 "slack": [{"ts": "1793174829.546299", "channel": "team-x", "text": "first 120 chars", "permalink": "https://…"}]}
```

Update statuses you can infer (a started task whose PRs are all non-draft → `review`; sessions do this themselves per their brief's "When done"), say which, and end with the 1–3 things to do next.

## `/hub triage`

Slack cutoff: only consider saved messages with `Message_ts` > `last_triage_ts` in `~/.hub/state.yaml` (results are sorted by timestamp: stop paging at the first older one; no file or key = no cutoff). Older saved items are never triaged. Jira keys are not cut off. When the triage is done (or the user stops), set `last_triage` and `last_triage_ts` to now (`date -Iseconds`, `date +%s`). Keep `tasks.yaml` a plain list: the cutoff lives in `state.yaml` only.

For each Jira key or Slack `ts` not yet in `tasks.yaml` (oldest Slack first):

1. Gather context: Slack thread or the messages before it, links it mentions (PRs, Jira, Confluence); for Jira, the ticket description and parent.
2. Show a short card: what is asked, what's unclear, likely repo, size.
3. Ask with AskUserQuestion (batch up to 4 items per call):
   - **Local task**: add it, `type` local, no Jira.
   - **Jira ticket**: create it with the `doctolib-base:jira` skill (project and parent asked or inferred from siblings), with the Slack permalink in the description; store its key in `jira`.
   - **Merge into t-xxx / KEY**: add the ref to that task's brief.
   - **Ask in Slack**: draft a reply in the thread with `slack_send_message_draft`; never send it. Task stays `inbox`.
   - **Ignore**: status `ignored` (so it never comes back).
   Jira tickets default to **Keep** (status `ready`) or **Ignore** (e.g. epics or stories I only own as a parent).
4. For kept tasks write `~/.hub/briefs/<id>.md`: goal, context gathered, links, acceptance criteria, open questions, and "Jira: KEY" when there is one. Set `repo` and `branch` (lowercase, `<jira-key>-<slug>` or `<slug>`). When the ticket has a Jira parent, set `parent` and add the `## Story context` block (see State). Sub-tickets of the same parent each get their own task (offer **Keep**, not **Merge**, unless I say otherwise).

Never transition Jira tickets or remove Slack saved items during triage; tell me which saved items I can clear. At the end, rewrite `~/.hub/inbox.json` with what is left untriaged (empty lists when nothing is).

## `/hub start <id>`

1. Need `status: ready` and a brief. Missing `repo` → ask (empty is fine for a task with no code). If the task has a `parent`, refresh the brief's `## Story context` block first (parent title/description from Jira, sibling tasks and their PRs from `tasks.yaml` and the PR search), replacing the old block. If the brief has no `## When done` section, append it (with the task's id):
   ```markdown
   ## When done
   Open PRs as drafts. Once the acceptance criteria are met, CI is green and you reviewed your own diff,
   mark each PR ready for review (`gh pr ready <number>`), then set this task to review:
   `yq -i '(.[] | select(.id == "<id>")).status = "review"' ~/.hub/tasks.yaml`.
   Never merge, and never mark a PR ready while CI fails or questions in this brief are still open: ask me.
   ```
2. Create the space with the session in it, in one command (`argv` is not run by a shell: `zsh -lic` loads `wt` and the `claude` alias (fnox)):
   ```bash
   out=$(herdr-app do space.new "$(jq -nc --arg n "<id> <title>" --arg f ~/Doctolib/<repo or nothing> --arg c '<command>' \
     '{name: $n, folder: $f, argv: ["zsh", "-lic", $c], focus: false}')")
   sp=$(jq -r .space <<<"$out"); term=$(jq -r .terminal <<<"$out")
   ```
   `<command>`:
   - repo cloned (`~/Doctolib/<repo>/.git` exists): `git fetch -q origin <branch> 2>/dev/null; cd "$(wt switch <branch> --no-cd -x pwd 2>/dev/null || wt switch --create <branch> --no-cd -x pwd)" && claude "$(cat ~/.hub/briefs/<id>.md)"`. The fetch makes a branch that exists on origin (someone else's PR to review, a task resumed elsewhere) known to `wt`, which then tracks it; only a branch nowhere yet is created. `-x pwd` prints the worktree's path: wt's own cd does not follow in `zsh -lic`, and Claude must start in the worktree (the app's diff panel reads its folder).
   - repo not cloned: `wt-clone git@github.com:doctolib/<repo>.git ~/Doctolib/<repo> && cd "$(wt switch --create <branch> --no-cd -x pwd)" && claude "$(cat ~/.hub/briefs/<id>.md)"`
   - no repo: `claude "$(cat ~/.hub/briefs/<id>.md)"`
3. Store `herdr: <sp>`, `status: in_progress`. If the task has a Jira key not already "En cours", always move it to "En cours" (`transitionJiraIssue`, transition id `31`), without asking.
4. Say how to jump in: `herdr-app do space.select '{"id":"<sp>"}'`.

Several ids → start each. A task's terminal: `herdr-app ls | jq -r --arg sp <sp> '.spaces[] | select(.id == $sp) | .tabs[].terminals[] | select(.app == "claude-code") | .terminal' | head -1`. To talk to it for me: `hc send <t> "<text>"`; to read it: `hc read <t> --lines 80`.

## `/hub add <text>`

Add a `manual` task in `ready` with a brief from the text (ask for the repo if the text doesn't say).

## `/hub hold <id> [why]`

Park a started task without losing where it was; do every step without asking, unless the wait is unclear.

1. **Gather**: the brief, the session's screen (`hc read <t> --lines 400`), and from `hc get <t>` its `foreground.cwd` (the worktree) and `labels["claude.session"]` (the Claude session id; missing → the newest `.jsonl` under `~/.config/claude/projects/<cwd with / and . as ->/`). Its PRs, and `git -C <worktree> status --short` for uncommitted work.
2. **Waiting on**: from `[why]`, else from the session; still unclear → ask me (one AskUserQuestion).
3. **Write `~/.hub/holds/<id>.md`** (in English, short, no secrets or patient data):
   ```markdown
   # <id> on hold since <date>
   ## Waiting on
   Who or what, with the link (Slack thread, PR, ticket), and how to tell it happened.
   ## Done so far
   Decisions and work, PRs with their state, what was tried and dropped.
   ## Next steps
   In order, from the moment the wait is over.
   ## State
   Worktree: <path> · branch: <branch> · uncommitted: <files or none> · Claude session: <id> (`claude --resume <id>` for the full history)
   ```
4. **Park**: `status: on_hold`, `waiting_on: <one line>`, drop `herdr`; `herdr-app do space.close '{"id":"<sp>","confirmed":true}'`. The worktree, the PRs and the Jira status stay.
5. Say in one line what it waits on and where the note is.

## `/hub resume <id>`

1. Need `status: on_hold` and its note. Show `Waiting on`; if the note says how to tell, check it (PR state, Slack thread) and say what you found, but resume anyway: I asked.
2. Start it like `/hub start` step 2, with these differences: `folder` = the worktree from the note (gone → `/hub start`'s branch step without `--create`), no branch step, and the prompt `"$(cat ~/.hub/briefs/<id>.md ~/.hub/holds/<id>.md)"` followed by: `This task was on hold: the note above says where it stopped. First check whether what it waited on has happened and tell me, then go on with the next steps.`
3. `herdr: <sp>`, `status: in_progress`, drop `waiting_on`; then delete the note: the session has it.

## `/hub drop <id> [why]`

Abandon a task not started (`ready`, `spec` or `inbox`) that is no longer needed. A started one → say to use `/hub done`.

1. **Why**: from `[why]`; none given → one line inferred from the brief, said back to me, not asked.
2. **Jira**: if the task has a key and no other open task shares it, ask me (one AskUserQuestion): "Close KEY as won't do (Recommended)" or "Leave it open". On yes, `getTransitionsForJiraIssue` and take the one to a "Won't do"/"Cancelled"/"Rejected" status, else the Done one (`71`), with a comment in English giving the reason and AI attribution.
3. **Drop**: `status: ignored`, `dropped: <why>`. The brief stays.
4. Say in one line what was done, Jira included.

## `/hub done <id>`

Run by me or by the board's Close button; do every step without asking, except the Jira close and the knowledge pick, which you ask in the same AskUserQuestion call.

1. **Gather** before anything is closed: the brief, the task's PRs (open and merged, with their descriptions: `gh pr view <n> -R <repo> --json title,body,state`), and the session's transcript if it still runs (`hc read <t> --lines 400`).
2. **Jira**: if the task has a key and no other task still open (not `done`/`ignored`) shares it, ask me whether to close the ticket (a single-select question, "Close KEY (Recommended)" first, put in the same AskUserQuestion call as the knowledge pick, with what is left to do if anything). On yes, move it to Done (`transitionJiraIssue`, transition id `71`). Do not comment the merged PRs: the PR links are added to the ticket automatically. A shared key stays as it is: say which task still holds it. An open PR left → don't transition, say so. No answer → leave the ticket as it is and say so.
3. **Knowledge**: from what step 1 gathered, list 3–7 things worth keeping beyond this task: a fix for a recurring error, a non-obvious procedure (an infra or deploy sequence), a decision and its reason, a gotcha in a repo or tool. Each one line, with where it came from. Skip what is only about this task, and anything with secrets or patient data. Ask which to keep (AskUserQuestion, multiSelect, up to 4 per question), then write each kept one with the knowledge-base MCP (`personnal-coding`). Not connected → say it needs `/mcp`, and print the kept items so I can paste them.
4. **Close**: set `status: done`; `herdr-app do space.close '{"id":"<sp>","confirmed":true}'` if the task has one. Worktrees stay (`wt prune` cleans merged ones in bulk).
5. Say in one line per step what was done.

---
name: hub
description: "Personal task hub: aggregates Jira tickets, Slack saved-for-later items, PRs and herdr agent sessions; triages new items and launches tasks in Herdr app spaces. Use when the user runs /hub (status, triage, start, add, hold, resume, drop, done) or asks what's on their plate, what to review, or to launch a task."
argument-hint: "[status|triage|start <id>|add <text>|hold <id> [why]|resume <id>|drop <id> [why]|done <id>]"
---

# Hub

One place for every task: Jira tickets assigned to me, Slack messages I saved for later, ad-hoc tasks. New items go through triage, then a task runs as its own Claude session in a space of the Herdr app.

## State: astern, through its CLI only

Tasks, briefs and hold notes live in `astern` (`astern --help`). Read and write them with its commands only, never its files. `--json` prints JSON; a refused command exits non-zero and says why: report it, don't work around it.

**Before any command**, check that astern is there and holds the old hub's tasks:

```bash
command -v astern >/dev/null || echo "astern is missing: run mise bootstrap"
held=$(astern list --all --json) && [ -f ~/.hub/tasks.yaml ] && comm -23 <(yq -r '.[].id' ~/.hub/tasks.yaml | sed 's/^[tT]-0*//' | sort) <(jq -r '.[].id' <<<"$held" | sed 's/^t-0*//' | sort) | sed 's/^/not imported: t-/'
```

Anything printed → stop and tell me: astern is missing or fails (its error), or the listed ids are not imported: give me the one-time import below to run (I quit the Herdr app first: its board would restart the astern daemon, which the script refuses). Capture nothing before the import: a new task could take the id of an old one, and the script refuses a database that already holds tasks. If it printed `error:` lines, it wrote nothing: show them; I fix `tasks.yaml` and run it again. If it says the database already holds tasks, `import_hub.README.txt` (downloaded beside it) says how to start over.

```bash
d=$(mktemp -d) && gh release download v0.0.1 -R fapont/astern -p 'import_hub*' -D "$d" && astern list && astern stop && python3 -I "$d/import_hub.py"
```

Once imported, run the check again; when it prints nothing, have me rename the old file, so that a forgotten reader fails visibly (the check and the board accept its absence): `mv ~/.hub/tasks.yaml ~/.hub/tasks.yaml.imported`.

`~/.hub/tasks.yaml` (renamed `tasks.yaml.imported` once checked), `briefs/` and `holds/` are the old store: never write them.

| To | Command |
|---|---|
| list | `astern list --all --json` (without `--all`: open ones; no briefs or notes) |
| read one, with brief and note | `astern show <id> --json` (`.brief`, `.on_hold.note`) |
| find who holds a reference | `astern list --link <kind>:<value> --json` (closed tasks too; one kind at a time: a Jira key may be under `jira` or `jira_linked`) |
| capture | `astern add '<Jira key, Slack permalink, URL or text>'` (an already captured key, permalink or PR gives back its task) |
| title, repo, brief | `astern update <id> --title '…' --repo <folder under ~/Doctolib> --brief-file -` (the brief on stdin, replaced whole) |
| links | `astern update <id> --link <kind>:<value>` / `--unlink …`: `jira`, `jira_linked`, `slack`, `url`, `pr`, `branch`, `session:herdr:<space>` (a warning names another task holding the same ticket, message or PR: tell me) |
| parent | `astern update <id> --parent <Jira key>` |
| status | `astern move <id> captured\|ready\|in_progress\|concluded\|dropped` (`--reason '…'`, one line, with `dropped`) |
| park, unpark | `astern hold <id> '<why, one line>' --note-file -` (an `in_progress` task only; on a task already on hold, no `--note-file` keeps its note), `astern resume <id>` |

Text from Jira, Slack or me never goes unquoted in a shell command: feed `--brief-file -` / `--note-file -` with a quoted heredoc (`<<'EOF'`), and single-quote titles, reasons and space names, writing an apostrophe inside as `'\''`.

Fields of a task:

- `status`: `captured` (kept or not triaged yet, too vague to start: needs goal, context, acceptance criteria) → `ready` → `in_progress` → `concluded` or `dropped`. `on_hold` (`reason`, `note`) = started, then parked for days on someone or something outside my reach: its session is closed. There is no review status: the board derives Review and Merged from the PRs.
- `repos`: folder under `~/Doctolib`, empty for a task with no code.
- Links: `jira` is the task's own ticket, one at most (transitions and "one ticket = one task" apply to it only). `jira_linked` = other keys this task carries (tickets it created while running, e.g. a staging and a prod split): their PRs belong to it. A sub-ticket triaged on its own still gets its own task. `branch`: the task's branch, one. `session:herdr:sp…`: its Herdr app space once started, one (`w…` = legacy herdr TUI).
- `parent` = the Jira parent of a ticket (the `parent` field of the Jira result). A sub-ticket is never merged into its parent's task. The brief of a task with a `parent` carries a `## Story context` block: the parent's key, title and description summary, and its sibling tasks (id, Jira key, title, status, PRs).

`~/.hub/` (never in the dotfiles repo; `mkdir -p ~/.hub && chmod 700 ~/.hub`) keeps what is not a task: `state.yaml` (`last_triage` ISO and `last_triage_ts` epoch: Slack cutoff for /hub triage) and the mod's `routines.yaml`. A routine that reads `~/.hub/tasks.yaml` must call `astern list --all --json` instead, and allow `Bash(astern list *)`.

The Herdr app's `hub` layout draws the tasks, the agents and the PRs live (mod `modules/herdr/home/.config/herdr-app/mods/hub`, whose buttons send `/hub …` to the Claude of the space named `hub`).

Tasks store references, not copies: Jira status, PRs and agent state are always read live. Briefs summarize; never copy secrets, tokens or patient data into astern or `~/.hub`.

## Sources

- **Jira**: `searchJiraIssuesUsingJql`, cloudId `doctolib.atlassian.net`, JQL `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`, fields `["summary","status","issuetype","parent"]`. The result is often saved to a file: read it with `jq -r '.issues.nodes[]|[.key,.fields.status.name,.fields.issuetype.name,.fields.parent.key // "",.fields.summary]|@tsv'`.
- **Slack**: `slack_search_public_and_private` with `filters: "is:saved"`, `sort: timestamp`, `response_format: detailed`, `include_context: false`. Not `has:pin`: it returns everyone's pins. Context for triage: `slack_read_thread` when the message has replies, else `slack_read_channel` with `latest=<ts>` and `limit: 10`.
- **PRs**:
  ```bash
  gh search prs --author=@me --state=open --json number,title,repository,url,isDraft --limit 50
  gh search prs --review-requested=@me --state=open --json number,title,repository,url,author --limit 50
  ```
  A PR belongs to a task when its title or branch holds one of the task's Jira keys (`jira`, then `jira_linked`) or its branch.
- **Sessions**: `herdr-app ls | jq -c '.spaces[] | {id, name, agents: [.tabs[].terminals[] | select(.app == "claude-code") | {terminal, status}]}'`: match `id` to a task's `session:herdr:` link; `status` is `working`, `blocked` (needs me), `done` or `idle`. Per terminal, `hc get <t>` adds `status.msg` (why it is blocked), `foreground.cwd` (the worktree), `labels["hub.ask"]` (the question the turn ended on) and `labels["claude.session"]` (the Claude session id); the labels are set by `hooks/herdr-turn.sh`.

**Legacy herdr TUI**: a task whose space id starts with `w` (not `sp`) still runs in the herdr TUI. For it use the TUI commands instead: `herdr agent list` (`workspace_id`, `agent_status`, `state_labels`, `agent_session.value`), `herdr pane read <ws>:p1 --source recent-unwrapped --lines N`, `herdr agent prompt <ws>:p1 "<text>"`, `herdr workspace focus|close <ws>`. Never start new tasks there.

Fetch the four sources in parallel.

## `/hub` or `/hub status`

Show, most urgent first, one line per item with its link:

1. **Needs me**: agents `blocked` (with `state_labels` text), PRs where my review is requested (people first, bots like renovate grouped on one line).
2. **In progress**: `in_progress` tasks not in review, with agent state and their PRs (draft or not).
3. **In review**: `in_progress` tasks whose open PRs are all out of draft, and my open PRs not tied to any task.
4. **Ready**: `ready` tasks.
5. **On hold**: one line, `<id> waiting on <on_hold.reason>` each; nothing more.
6. **Inbox**: count of Jira keys and Slack saved items no task links yet (see triage), with "run `/hub triage`".

End with the 1–3 things to do next.

## `/hub triage`

Slack cutoff: only consider saved messages with `Message_ts` > `last_triage_ts` in `~/.hub/state.yaml` (results are sorted by timestamp: stop paging at the first older one; no file or key = no cutoff). Older saved items are never triaged. Jira keys are not cut off. When the triage is done (or the user stops), set `last_triage` and `last_triage_ts` to now (`date -Iseconds`, `date +%s`). What is already captured: `astern list --all --json | jq -r '.[].links[] | select(.kind == "jira" or .kind == "jira_linked" or .kind == "slack") | .value'` (compare Slack permalinks without their `?…` part).

For each Jira key or Slack saved item not in there (oldest Slack first):

1. Gather context: Slack thread or the messages before it, links it mentions (PRs, Jira, Confluence); for Jira, the ticket description and parent.
2. Show a short card: what is asked, what's unclear, likely repo, size.
3. Ask with AskUserQuestion (batch up to 4 items per call):
   - **Local task**: `astern add` it, no Jira.
   - **Jira ticket**: create it with the `doctolib-base:jira` skill (project and parent asked or inferred from siblings), with the Slack permalink in the description; capture the permalink (or text), then `--link jira:<KEY>`.
   - **Merge into t-xxx / KEY**: `--link slack:<permalink>` or `--link jira_linked:<KEY>` on that task, and add the context to its brief.
   - **Ask in Slack**: draft a reply in the thread with `slack_send_message_draft`; never send it. Capture it; it stays `captured`.
   - **Ignore**: capture it, then `astern move <id> dropped --reason ignored` (so it never comes back).
   Jira tickets default to **Keep** (ends `ready`) or **Ignore** (e.g. epics or stories I only own as a parent).
4. For kept tasks: `astern add` the key or permalink, then `astern update <id>` with a real `--title`, `--repo`, `--link branch:<name>` (lowercase, `<jira-key>-<slug>` or `<slug>`) and `--brief-file -` (goal, context gathered, links, acceptance criteria, open questions, and "Jira: KEY" when there is one), then `astern move <id> ready`. When the ticket has a Jira parent, `--parent <KEY>` and add the `## Story context` block (see State). Sub-tickets of the same parent each get their own task (offer **Keep**, not **Merge**, unless I say otherwise).

Never transition Jira tickets or remove Slack saved items during triage; tell me which saved items I can clear.

## `/hub start <id>`

1. Need `status: ready` and a brief. No repo → ask (none is fine for a task with no code). A repo and no `branch` link → pick one as in triage. If the task has a `parent`, refresh the brief's `## Story context` block first (parent title/description from Jira, sibling tasks from `astern list --all --json` and their PRs from the PR search), replacing the old block. The brief ends with this `## When done` section: add it, or replace an older one (an imported brief still says to edit `tasks.yaml`), writing the task's id for `<id>`:
   ```markdown
   ## When done
   Open PRs as drafts, and link each to this task: `astern update <id> --link pr:<PR URL>`.
   Once the acceptance criteria are met, CI is green and you reviewed your own diff,
   mark each PR ready for review (`gh pr ready <number>`): the hub board moves the task to Review by itself.
   Never merge, and never mark a PR ready while CI fails or questions in this brief are still open: ask me.
   ```
2. Create the space with the session in it, in one command (`argv` is not run by a shell: `zsh -lic` loads `wt`, `astern` and `fnox`):
   ```bash
   c=$(cat <<'EOF'
   <command>
   EOF
   )
   out=$(herdr-app do space.new "$(jq -nc --arg n '<id> <title>' --arg f ~/Doctolib/<repo or nothing> --arg c "$c" \
     '{name: $n, folder: $f, argv: ["zsh", "-lic", $c], focus: false}')")
   sp=$(jq -r .space <<<"$out"); term=$(jq -r .terminal <<<"$out")
   ```
   `<command>` ends by starting `<claude>`, so that the session's cost counts for the task (the `claude` alias does not apply after `astern exec`: keep `fnox exec --`):
   `<claude>` = `astern exec <id> -- fnox exec -- claude "$(astern show <id> --json | jq -r .brief)"`
   - repo cloned (`~/Doctolib/<repo>/.git` exists): `git fetch -q origin <branch> 2>/dev/null; cd "$(wt switch <branch> --no-cd -x pwd 2>/dev/null || wt switch --create <branch> --no-cd -x pwd)" && <claude>`. The fetch makes a branch that exists on origin (someone else's PR to review, a task resumed elsewhere) known to `wt`, which then tracks it; only a branch nowhere yet is created. `-x pwd` prints the worktree's path: wt's own cd does not follow in `zsh -lic`, and Claude must start in the worktree (the app's diff panel reads its folder).
   - repo not cloned: `wt-clone git@github.com:doctolib/<repo>.git ~/Doctolib/<repo> && cd "$(wt switch --create <branch> --no-cd -x pwd)" && <claude>`
   - no repo: `<claude>`
3. `astern update <id> --link session:herdr:<sp>` (with `--unlink session:herdr:<old>` if it still has one; a task with a repo and no `branch` link gets `--link branch:<branch>` too: without it or a Jira key the board never sees its PRs), then `astern move <id> in_progress`. If the task has a Jira key not already "En cours", always move it to "En cours" (`transitionJiraIssue`, transition id `31`), without asking.
4. Say how to jump in: `herdr-app do space.select '{"id":"<sp>"}'`.

Several ids → start each. A task's terminal: `herdr-app ls | jq -r --arg sp <sp> '.spaces[] | select(.id == $sp) | .tabs[].terminals[] | select(.app == "claude-code") | .terminal' | head -1`. To talk to it for me: `hc send <t> "<text>"`; to read it: `hc read <t> --lines 80`.

## `/hub add <text>`

`astern add` the text (ask for the repo if it doesn't say), write its brief, repo and `--link branch:<name>` (when it has a repo) with `astern update`, then `astern move <id> ready`.

## `/hub hold <id> [why]`

Park a started task without losing where it was; do every step without asking, unless the wait is unclear.

1. **Gather**: the brief, the session's screen (`hc read <t> --lines 400`), and from `hc get <t>` its `foreground.cwd` (the worktree) and `labels["claude.session"]` (the Claude session id; missing → the newest `.jsonl` under `~/.config/claude/projects/<cwd with / and . as ->/`). Its PRs, and `git -C <worktree> status --short` for uncommitted work.
2. **Waiting on**: from `[why]`, else from the session; still unclear → ask me (one AskUserQuestion).
3. **Write the note** (in English, short, no secrets or patient data), passed on stdin to step 4's `astern hold`:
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
4. **Park**: `astern hold <id> '<waiting on, one line>' --note-file -`; only once it succeeded, `astern update <id> --unlink session:herdr:<sp>` and `herdr-app do space.close '{"id":"<sp>","confirmed":true}'`. The worktree, the PRs and the Jira status stay.
5. Say in one line what it waits on and where the note is.

## `/hub resume <id>`

1. Need a task on hold (`.on_hold` in `astern show <id> --json`). Show what it waits on; if the note says how to tell, check it (PR state, Slack thread) and say what you found, but resume anyway: I asked.
2. If the brief's `## When done` section is not `/hub start`'s (an older one says to edit `tasks.yaml`, or links no PR), replace it. Then start it like `/hub start` step 2 (the command goes in the same quoted heredoc), with these differences: `folder` = the worktree from the note (gone → `/hub start`'s branch step without `--create`), no branch step, and `<claude>` is, after any `cd … &&`:
   `p="$(astern show <id> --json | jq -r '.brief, (.on_hold.note // empty)')" && astern resume <id> && astern exec <id> -- fnox exec -- claude "$p"$'\n\n''This task was on hold: the note above says where it stopped. First check whether what it waited on has happened and tell me, then go on with the next steps.'`
   The command reads the note before it resumes: resuming removes it (if Claude then failed to start, `astern log <id>` still has it, in the `held` event).
3. `astern update <id> --link session:herdr:<sp>`.

## `/hub drop <id> [why]`

Abandon a task not started (`ready` or `captured`) that is no longer needed. A started one → say to use `/hub done`.

1. **Why**: from `[why]`; none given → one line inferred from the brief, said back to me, not asked.
2. **Jira**: if the task has a key and no other open task shares it, ask me (one AskUserQuestion): "Close KEY as won't do (Recommended)" or "Leave it open". On yes, `getTransitionsForJiraIssue` and take the one to a "Won't do"/"Cancelled"/"Rejected" status, else the Done one (`71`), with a comment in English giving the reason and AI attribution.
3. **Drop**: `astern move <id> dropped --reason '<why>'`. The brief stays.
4. Say in one line what was done, Jira included.

## `/hub done <id>`

Run by me or by the board's Close button; do every step without asking, except the Jira close and the knowledge pick, which you ask in the same AskUserQuestion call.

1. **Gather** before anything is closed: the brief, the task's PRs (open and merged, with their descriptions: `gh pr view <n> -R <repo> --json title,body,state`), and the session's transcript if it still runs (`hc read <t> --lines 400`).
2. **Jira**: if the task has a key and no other open task (`astern list --json`) shares it, ask me whether to close the ticket (a single-select question, "Close KEY (Recommended)" first, put in the same AskUserQuestion call as the knowledge pick, with what is left to do if anything). On yes, move it to Done (`transitionJiraIssue`, transition id `71`). Do not comment the merged PRs: the PR links are added to the ticket automatically. A shared key stays as it is: say which task still holds it. An open PR left → don't transition, say so. No answer → leave the ticket as it is and say so.
3. **Knowledge**: from what step 1 gathered, list 3–7 things worth keeping beyond this task: a fix for a recurring error, a non-obvious procedure (an infra or deploy sequence), a decision and its reason, a gotcha in a repo or tool. Each one line, with where it came from. Skip what is only about this task, and anything with secrets or patient data. Ask which to keep (AskUserQuestion, multiSelect, up to 4 per question), then write each kept one with the knowledge-base MCP (`personnal-coding`). Not connected → say it needs `/mcp`, and print the kept items so I can paste them.
4. **Close**: `astern move <id> concluded`; `herdr-app do space.close '{"id":"<sp>","confirmed":true}'` if the task has one. Worktrees stay (`wt prune` cleans merged ones in bulk).
5. Say in one line per step what was done.

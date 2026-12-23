# Workflow: worktrees via worktrunk

Every repo is a bare clone under `~/Doctolib/<repo>/.git` or `~/Perso/<repo>/.git`, with worktrees as sibling folders (`~/Doctolib/<repo>/<branch>`).

Before starting work on any new topic/task in a git repo, always create a dedicated worktree with `wt switch --create <branch>` (worktrunk) instead of working directly in an existing checkout. Never work on an unrelated topic inside someone else's or the main worktree.

- New repo: `wt-clone <url> ~/Doctolib/<repo>` (or `~/Perso/<repo>` for personal repos). `wt-clone` is a zsh function: it bare-clones into `<repo>/.git`, cds there and checks out the default branch as the first worktree.
- New task in an existing repo: `wt switch --create <branch-name>`.
- Done: `wt remove` after the branch is merged, or `wt prune` to bulk-clean everything already merged.

# Before opening a pull request

Prove the change with evidence observed in this session, the most direct one it allows: reproduce the failure, fix, watch the same reproduction pass; run what the repo's CI runs (lint, typecheck, tests, `terraform validate`); for UI or runtime behavior, run it and look. Say in the PR description how it was proved. No proof possible → say so instead of opening it as if it were done.

# After opening a pull request

Give its link and hand back: don't wait for its CI. The Herdr hub watches every PR of mine: it wakes the agent on the PR when its CI turns red, changes are requested or review comments arrive, and when its CI turns green on a draft (mark it ready yourself once the work is done); and its `pr-verdict` routine reads the Terraform Enterprise plans and tells me whether it is ready to merge. When woken about a PR, fix it with the `pr-care` skill (`~/.agents/skills/pr-care`). Outside the Herdr app (`HC_TERMINAL_ID` unset) nothing watches it: watch it yourself with `pr-care`. Never merge it.

# Handing back

When you stop and hand back to me (the work is done, or you need me), end with a short handoff I can read without the rest of the session: **Done**: what changed, in one line. **Proof**: how you know it works. **You decide**: each question for me, one per line, ending with `?`. If something blocks you, a line starting with `⛔` saying what and what you need. Skip the parts that are empty.

# Google Workspace CLI

- Use `gws` for Google Workspace operations (Calendar, Drive, Gmail, Sheets, Docs, Slides, Tasks, Forms)
- Always include `--sanitize "projects/doctolib-gws-cli/locations/europe-west4/templates/gws-filter"` on every gws API command
- Use `gws schema <service.resource.method>` to discover available parameters

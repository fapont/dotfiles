---
name: pr-care
description: "Fix a pull request when it breaks, and judge whether it is ready to merge. The Herdr hub watches my PRs and wakes the agent on a PR when its CI turns red, changes are requested or new review comments arrive: fix what my change broke, answer every review comment (after my go on the plan). Its pr-verdict routine judges a PR once green: Terraform Enterprise plans, merge gate, verdict. Use when told a PR's CI fails, changes were requested or it has unresolved review comments, when asked to fix, check, judge or take care of a PR, to read its Terraform plan, or to watch one now (outside Herdr)."
argument-hint: "[pr-url|number]"
---

# PR care

The PR is the argument, else the one of the current branch: `gh pr view --json url -q .url`.

## Who watches a PR

Not the agent that opened it. Once a PR is open, give its link and hand back: the Herdr hub watches every PR of mine
(GitHub, every minute, as long as the PR is open) and:

- **CI turns red, changes are requested, or new review comments arrive** (people, or the review bot that comments every PR
  and whose threads must all be resolved before merging) → it wakes the agent on the PR (its hub task's agent, else any
  agent working on the PR's branch) with what happened: that agent handles it with **1. Fix** below. With no agent on the
  PR, the `ci-watcher` routine only explains a red CI.
- **CI turns green on a draft** → it wakes the agent on the PR: if the work is done (acceptance criteria met, your own
  diff reviewed, no open question), mark it ready yourself (`gh pr ready`), which starts the review bot; else say what is
  missing.
- **CI turns green on a PR ready for review** (Terraform Enterprise plans and the review bot's job included) → the
  `pr-verdict` routine judges it with **2. Verdict**, read-only, and shows the verdict in Herdr (toast and Routines page).

The review bot only reviews PRs ready for review, as a CI job: a draft gets no review comments. The flow: iterate as a
draft until the CI is green, then the agent marks it ready itself; the bot's job then runs within the CI the hub watches,
and its comments, if any, wake the agent on the PR.

Watch a PR yourself only when asked to ("watch it now", "babysit it"), or outside the Herdr app (`HC_TERMINAL_ID` unset), where
nothing else will:

```bash
sleep 30   # right after opening, the checks aren't registered yet and gh would exit at once
gh pr checks "$PR" --watch --fail-fast -i 30; echo "exit=$?"   # Claude: run_in_background, you are woken when it exits
```

`exit=0` all green → 2. `exit=1` a check failed → 1. The Terraform Enterprise statuses are checks too, so this waits for the plans.

## 1. Fix: CI red, or review comments

1. What failed: `gh pr checks "$PR" --json name,state,link -q '.[] | select(.state == "FAILURE")'`.
   - GitHub Actions (`…/actions/runs/<run>/job/<job>`): `gh run view <run> --job <job> --log-failed | tail -n 200`.
   - Terraform Enterprise: `tfe-plans` prints the `ERROR` lines of the failed plans.
   - A check with no log, like the review bot's "Open important findings": red while its threads are open. It is not a
     CI failure to debug: handle those threads (3), the check turns green once they are resolved.
   - Review threads and comments (people, Lens and other bots): `gh pr view "$PR" --comments` and every unresolved thread,
     with its id, path, line and comments:
     ```bash
     set -- $(echo "$PR" | awk -F/ '{print $4, $5, $7}')   # owner repo number
     gh api graphql -F o="$1" -F r="$2" -F n="$3" -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved path line comments(first:20){nodes{author{login} body}}}}}}}'        --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)'
     ```
2. Check each failure and each finding against the code before changing anything; a bot can be wrong.
   - Caused by my change, or a real finding → the smallest fix (prefer deleting or narrowing code), proved locally, commit, push.
   - Flaky or infra (timeout, runner lost, unrelated test) → `gh run rerun <run> --failed` once.
   - Nit, rare case, out of scope, or a wrong finding → don't change the code: reply with the reason, resolve the thread, list it as a follow-up in the report.
3. **Every comment gets an answer**, after an automatic review (Lens, other bots) or a manual one, relevant or not: none is skipped, ignored or left open. Go through all the unresolved threads and review comments, not only the latest ones.
   - Fixed: reply with the commit, then resolve the thread.
   - Declined: reply with the reason, then resolve the thread.
   - Can't resolve it (a comment that is not a thread, a thread I'm not allowed to resolve, a question for me): reply anyway and list it in the report.
   Resolve with `gh api graphql -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -f id=<thread id>`.

   **My go first, for review comments**: before pushing a fix for a comment, posting a reply or resolving a thread, show me
   the plan, one line per unresolved thread (`path:line`, who, the gist, then **fix**: what you'll change / **decline**:
   why / **ask**: what you need from me), and ask once with AskUserQuestion: "Go with this plan (Recommended)" or "Change
   it". Then do it all, and say what was done. (A red CI with no comment involved needs no go: fix it.)
4. Keep the PR the size its goal needs: review loops grow a PR one cheap-looking fix at a time.
5. After pushing, hand back: the hub wakes you again if the CI is still red, and `pr-verdict` judges it once green. Stop after
   3 rounds on the same PR, or when the fix is outside the change (someone else's code, a product decision): **⛔ blocked**, say what you'd do.

## 2. Verdict: is it ready to merge?

1. If the PR has a `Terraform Enterprise/…` check, read the plans: `~/.agents/skills/pr-care/tfe-plans "$PR"`. Summarize per workspace: counts, then every `delete` and `replace` first, each one named. A plan that destroys or replaces something I didn't obviously ask for = say it loudly, it's the reason this step exists.
2. The merge gate, on the current head:
   ```bash
   gh pr view "$PR" --json state,isDraft,mergeStateStatus,reviewDecision
   set -- $(echo "$PR" | awk -F/ '{print $4, $5, $7}')   # owner repo number
   gh api graphql -F o="$1" -F r="$2" -F n="$3" --jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)] | length' \
     -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{isResolved}}}}}'
   ```
   When you may change the PR (not in the read-only `pr-verdict` routine):
   - `mergeStateStatus` `BEHIND`: rebase on the base, `git push --force-with-lease`. `DIRTY`: resolve the conflicts if they are in this change's files; otherwise blocked.
   - Unresolved threads or `reviewDecision` `CHANGES_REQUESTED`: handle them as in 1.
3. Verdict, one of:
   - **✅ ready to merge**: gate clean (`CLEAN`, or only my approval left).
   - **👀 waiting for review**: only a human approval is missing (`REVIEW_REQUIRED`), or it is still a draft.
   - **⛔ blocked**: what blocks, what you tried, what is needed.

   One line: the verdict, plus `TF +a ~c -d` if any. In Herdr it is the run's last line (the toast and the Inbox show it);
   outside Herdr, notify with the PR link:
   ```bash
   terminal-notifier -title "<repo>#<n>" -message "✅ ready · TF +0 ~1 -0" -open "$PR"   # macOS
   notify-send "<repo>#<n>" "✅ ready · TF +0 ~1 -0"                                  # Linux
   ```

## Replying on GitHub

Every comment posted for me starts with this callout, the reply itself below it:

```md
> [!NOTE]
> 🤖 **<model> responding on behalf of <my GitHub login>**

Conclusion first, then the evidence (file:line, check, output). No filler, no thanks.
```

Use the model name the harness reports, never a guess. Resolve a thread only once the reply is posted.

## Report

PR link, final head, verdict, how the change was proved, TF summary, decisions taken for me, declined findings (follow-ups).

## Rules

- Never merge, never approve, never enable auto-merge: that's mine. Marking a draft ready is the agent's, once its CI is
  green and the work done.
- Push only to the PR's own branch; force only with `--force-with-lease`.
- Logs and plans can hold secrets (sensitive values TFE didn't mask, tokens in logs) and personal data (emails in IAM bindings): never quote them back, never copy them anywhere, never put them in a comment. Resource addresses and counts only.
- `tfe-plans` needs `TF_TOKEN` (from fnox); never print it or put it in a URL.

---
name: pr-care
description: "Take care of a pull request once it is open: wait for its CI without burning tokens, fix what my change broke, read the Terraform Enterprise plans, check it is ready to merge, and notify me. Use right after opening a PR (`gh pr create`), or when the user asks to watch, babysit or take care of a PR, or to check its CI or Terraform plan."
argument-hint: "[pr-url|number]"
---

# PR care

The PR is the argument, else the one of the current branch: `gh pr view --json url -q .url`.

## 1. Wait for the CI

Waiting costs nothing: `gh` polls, no model call. Claude: run it with `run_in_background`, you are woken when it exits. Other agents: run it in the foreground.

```bash
sleep 30   # right after opening, the checks aren't registered yet and gh would exit at once
gh pr checks "$PR" --watch --fail-fast -i 30; echo "exit=$?"
```

`exit=0` all green → 2. `exit=1` a check failed → 3. The Terraform Enterprise statuses are checks too, so this waits for the plans.

## 2. Green: is it ready to merge?

1. If the PR has a `Terraform Enterprise/…` check, read the plans: `~/.agents/skills/pr-care/tfe-plans "$PR"`. Summarize per workspace: counts, then every `delete` and `replace` first, each one named. A plan that destroys or replaces something I didn't obviously ask for = say it loudly, it's the reason this step exists.
2. The merge gate, on the current head:
   ```bash
   gh pr view "$PR" --json state,isDraft,mergeStateStatus,reviewDecision
   set -- $(echo "$PR" | awk -F/ '{print $4, $5, $7}')   # owner repo number
   gh api graphql -F o="$1" -F r="$2" -F n="$3" --jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)] | length' \
     -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{isResolved}}}}}'
   ```
   - `mergeStateStatus` `BEHIND`: rebase on the base, `git push --force-with-lease`, back to 1. `DIRTY`: resolve the conflicts if they are in this change's files, same; otherwise blocked.
   - Unresolved threads or `reviewDecision` `CHANGES_REQUESTED`: handle them as in 3, back to 1.
3. Verdict, one of:
   - **✅ ready to merge**: gate clean (`CLEAN`, or only my approval left).
   - **👀 waiting for review**: only a human approval is missing (`REVIEW_REQUIRED`), or it is still a draft.
   - **⛔ blocked**: what blocks, what you tried, what is needed.
4. Notify, with the PR link and one line (verdict, plus `TF +a ~c -d` if any):
   ```bash
   terminal-notifier -title "<repo>#<n>" -message "✅ ready · TF +0 ~1 -0" -open "$PR"   # macOS
   notify-send "<repo>#<n>" "✅ ready · TF +0 ~1 -0"                                  # Linux
   ```

## 3. Red, or review findings

1. What failed: `gh pr checks "$PR" --json name,state,link -q '.[] | select(.state == "FAILURE")'`.
   - GitHub Actions (`…/actions/runs/<run>/job/<job>`): `gh run view <run> --job <job> --log-failed | tail -n 200`.
   - Terraform Enterprise: `tfe-plans` prints the `ERROR` lines of the failed plans.
   - Review threads and comments (people, Lens and other bots): `gh pr view "$PR" --comments` and the unresolved threads. Only what came after the latest push.
2. Check each failure and each finding against the code before changing anything; a bot can be wrong.
   - Caused by my change, or a real finding → the smallest fix (prefer deleting or narrowing code), proved locally, commit, push, back to 1.
   - Flaky or infra (timeout, runner lost, unrelated test) → `gh run rerun <run> --failed` once, back to 1.
   - Nit, rare case, out of scope, or a wrong finding → don't change the code: reply with the reason, resolve the thread, list it as a follow-up in the report.
3. Keep the PR the size its goal needs: review loops grow a PR one cheap-looking fix at a time.
4. Stop after 3 rounds, or when the fix is outside the change (someone else's code, a product decision): **⛔ blocked**, notify, say what you'd do.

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

- Never merge, never approve, never mark ready for review, never enable auto-merge: that's mine.
- Push only to the PR's own branch; force only with `--force-with-lease`.
- Logs and plans can hold secrets (sensitive values TFE didn't mask, tokens in logs) and personal data (emails in IAM bindings): never quote them back, never copy them anywhere, never put them in a comment. Resource addresses and counts only.
- `tfe-plans` needs `TF_TOKEN` (from fnox); never print it or put it in a URL.

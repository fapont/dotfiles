---
name: pr-care
description: "Take care of a pull request once it is open: wait for its CI without burning tokens, fix what my change broke, read the Terraform Enterprise plans, and notify me when everything is green. Use right after opening a PR (`gh pr create`), or when the user asks to watch, babysit or take care of a PR, or to check its CI or Terraform plan."
argument-hint: "[pr-url|number]"
---

# PR care

The PR is the argument, else the one of the current branch: `gh pr view --json url,number,headRefName -q .url`.

## 1. Wait for the CI

Waiting costs nothing: `gh` polls, no model call. Claude: run it with `run_in_background`, you are woken when it exits. Other agents: run it in the foreground.

```bash
sleep 30   # right after opening, the checks aren't registered yet and gh would exit at once
gh pr checks "$PR" --watch --fail-fast -i 30; echo "exit=$?"
```

`exit=0` all green, `exit=1` a check failed. The Terraform Enterprise statuses are checks too, so this waits for the plans.

## 2. Green

1. If the PR has a `Terraform Enterprise/…` check, read the plans: `~/.agents/skills/pr-care/tfe-plans "$PR"`. Summarize per workspace: counts, then every `delete` and `replace` first, each one named. A plan that destroys or replaces something I didn't obviously ask for = say it loudly, it's the reason this step exists.
2. Notify, with the PR link and one line (✅ CI green, plus `TF: +a ~c -d` if any):
   ```bash
   terminal-notifier -title "<repo>#<n>" -message "✅ CI green · TF +0 ~1 -0" -open "$PR"   # macOS
   notify-send "<repo>#<n>" "✅ CI green · TF +0 ~1 -0"                                  # Linux
   ```

## 3. Red

1. What failed: `gh pr checks "$PR" --json name,state,link -q '.[] | select(.state == "FAILURE")'`.
   - GitHub Actions (`…/actions/runs/<run>/job/<job>`): `gh run view <run> --job <job> --log-failed | tail -n 200`.
   - Terraform Enterprise: `tfe-plans` prints the `ERROR` lines of the failed plans.
2. Caused by my change → fix it, commit, push, back to step 1. Flaky or infra (timeout, runner lost, unrelated test) → `gh run rerun <run> --failed` once, back to step 1.
3. Stop after 3 rounds, or when the fix is outside the change (someone else's code, a product decision): notify `❌ CI red: <check>, <why>` and say what you'd do.

## Rules

- Never merge, never approve, never mark ready for review: that's mine.
- Logs and plans can hold secrets (sensitive values TFE didn't mask, tokens in logs) and personal data (emails in IAM bindings): never quote them back, never copy them anywhere. Resource addresses and counts only.
- `tfe-plans` needs `TF_TOKEN` (from fnox); never print it or put it in a URL.

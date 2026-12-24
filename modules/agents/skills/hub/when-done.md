## When done
If the brief above says no PR, it wins: open none, don't ask, and hand back once its acceptance criteria are met. Otherwise:

Open PRs as drafts, and link each to this task: `astern update <id> --link pr:<PR URL>`.
Once the acceptance criteria are met, CI is green and you reviewed your own diff,
mark each PR ready for review (`gh pr ready <number>`): the hub board moves the task to Review by itself.
Never merge, and never mark a PR ready while CI fails or questions in this brief are still open: ask me.

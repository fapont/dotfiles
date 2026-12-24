#!/bin/sh
# Claude hook inside herdr: labels the agent for the sidebar / hub board and sends a macOS
# notification whose click jumps to this very agent (a peek for one of the board's own sessions, which have no space).
#   stop     the turn ended: "⛔ <what blocks>" if it says it is blocked, "❓ <the question>" if it ends on one,
#            else "✓ finished" (no notification: it waits in the hub's Queue). In the app, all it said goes
#            to ~/.hub/handoffs/<terminal>.md, which the Queue shows.
#   blocked  a permission prompt or question dialog is up
#   start    the session starts, resumes or is cleared: names it on its terminal, for the board to know it before
#            its first turn ends. Prints nothing: the session would read it.
# In a task's session (`astern exec`), in Herdr or not, `stop` also records a turn's final report on the task.
# Two hosts: the Herdr app (herdr-core terminal, $HC_TERMINAL_ID) and the herdr TUI ($HERDR_ENV).
# ponytail: TUI branch kept while sessions still run there; drop it once everything is in the app.
if [ -n "$HC_TERMINAL_ID" ]; then host=app
elif [ "$HERDR_ENV" = 1 ]; then host=tui
elif [ "$1" = stop ] && [ -n "$ASTERN_TASK" ]; then host=  # outside Herdr: the report only
else exit 0
fi
input=$(cat)
if [ "$1" = start ]; then
  [ "$host" != app ] || hc label "$HC_TERMINAL_ID" "claude.session=$(printf '%s' "$input" | jq -r .session_id)" >/dev/null 2>&1
  exit 0
fi
pane=$HERDR_PANE_ID term=$HC_TERMINAL_ID

if [ "$1" = blocked ]; then
  message=$(printf '%s' "$input" | jq -r .message)
  # The app gets blocked and its message from Claude itself (OSC 7501).
  [ $host = tui ] && herdr pane report-metadata "$pane" --source user:claude-notify --agent claude --state-label blocked="$message" >/dev/null
  title="needs your permission"
else
  # The last text Claude wrote this turn. From the hook's input: the transcript may not hold it yet
  # (a question then read as finished). The transcript is for a Claude that doesn't send it.
  message=$(printf '%s' "$input" | jq -r '.last_assistant_message // ""')
  [ -n "$message" ] || message=$(tail -n 300 "$(printf '%s' "$input" | jq -r .transcript_path)" |
    jq -rs '[.[] | select(.type == "assistant") | .message.content[]? | select(.type == "text") | .text] | last // ""')
  # A handoff (AGENTS.md) has a Done and a Proof label, at the start of a line. Sent in the background with no stream
  # of the hook's: it never holds the turn, and an astern with no `report` changes nothing.
  has_label() {
    printf '%s\n' "$message" | grep -qiE "^[[:space:]]*(>[[:space:]]*)*(([-*+]|[0-9]+[.)])[[:space:]]+)?(#+[[:space:]]+)?(\*\*|__)?$1(\*\*|__)?[[:space:]]*(:|—|–|-[[:space:]]|\$)"
  }
  if [ -n "$ASTERN_TASK" ] && [ -z "$ASTERN_RUN$ASTERN_DEFINING" ] && has_label Done && has_label Proof; then
    author=claude:$(printf '%s' "$input" | jq -r .session_id)
    { printf '%s\n' "$message" | astern report --author="$author"; } </dev/null >/dev/null 2>&1 &
  fi
  [ -n "$host" ] || exit 0
  if [ $host = app ]; then
    mkdir -p "$HOME/.hub/handoffs"
    printf '%s\n' "$message" >"$HOME/.hub/handoffs/$term.md"
  fi
  # ponytail: keyword heuristic on the end of the text; a model call if it misfires often.
  ask='\?|dis-moi|tu (veux|préfères)|confirme|à toi de|ton (choix|go)|tell me|let me know|your call|should i|do you want'
  if printf '%s' "$message" | tail -c 600 | grep -q '⛔'; then
    title="is stuck"
    label="⛔ $(printf '%s' "$message" | grep '⛔' | tail -n 1 | sed 's/^[-*> ]*//; s/\*\*//g; s/⛔ *//' | cut -c1-120)"
  elif printf '%s' "$message" | tail -c 600 | grep -qiE "$ask"; then
    title="asks you"
    message=$(printf '%s' "$message" | grep -iE "$ask" | tail -n 1)
    # The question itself, so the sidebar and the hub board can show it.
    label="❓ $(printf '%s' "$message" | sed 's/^[-*> ]*//; s/\*\*//g' | cut -c1-120)"
  else
    label="✓ finished" title="finished"
  fi
  if [ $host = app ]; then
    # hub.ask for the board; claude.session for /hub hold (claude --resume).
    # hub.handoff stamps the saved handoff, so the Queue re-reads it.
    hc label "$term" "hub.ask=$label" "hub.handoff=$(date +%s)" "claude.session=$(printf '%s' "$input" | jq -r .session_id)" >/dev/null
  else
    herdr pane report-metadata "$pane" --source user:claude-turn --agent claude \
      --state-label idle="$label" --state-label done="$label" >/dev/null
  fi
  message=$(printf '%s' "$message" | grep -v '^[[:space:]]*$' | tail -n 1 | cut -c1-200)  # the line shown
fi

# A finished turn waits in the Queue: only what needs me notifies at once.
[ "$title" = finished ] && exit 0
# Not for the agent I'm looking at; the click focuses this agent.
if [ $host = app ]; then
  [ "$(herdr-app status 2>/dev/null | jq -r .agent)" = "$term" ] && exit 0
  got=$(hc get "$term")
  # A board session (label hub.session) has no space: it is named after its kind, and the click peeks at it.
  name=$(printf '%s' "$got" | jq -r '.labels | if .["hub.session"] == "spec" then "Spec \(.["hub.task"])"
    elif .["hub.session"] == "lessons" then "Lessons \(.["hub.task"])"
    elif .["hub.session"] == "triage" then "Triage" elif .["hub.session"] then "Hub" else "" end')
  if [ -n "$name" ]; then
    action=terminal.peek
  else
    action=agent.focus
    space=$(printf '%s' "$got" | jq -r '.labels["herdr.space"] // ""')
    name=$(herdr-app ls 2>/dev/null | jq -r --arg s "$space" '.spaces[] | select(.id == $s) | .name')
  fi
  group=$term app_id=dev.herdr.app
  focus="$(command -v herdr-app) do $action '{\"terminal\":\"$term\"}'"
else
  [ "$(herdr agent get "$pane" | jq -r .result.agent.focused)" = true ] && exit 0
  ws=${pane%%:*}
  name=$(herdr workspace list | jq -r --arg ws "$ws" '.result.workspaces[] | select(.workspace_id == $ws) | .label')
  group=$pane app_id=com.mitchellh.ghostty
  focus="$(command -v herdr) agent focus $pane"
fi
terminal-notifier -group "$group" -title "${name:-${space:-$ws}}" -subtitle "$title" -message "\\${message:-…}" \
  -activate "$app_id" -execute "$focus" >/dev/null 2>&1
exit 0

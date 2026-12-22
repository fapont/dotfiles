#!/bin/sh
# Claude hook inside herdr: labels the agent for the sidebar / hub board and sends a macOS
# notification whose click jumps to this very agent.
#   stop     the turn ended: "❓ <the question>" if it ends on one, else "✓ finished"
#   blocked  a permission prompt or question dialog is up
# Two hosts: the Herdr app (herdr-core terminal, $HC_TERMINAL_ID) and the herdr TUI ($HERDR_ENV).
# ponytail: TUI branch kept while sessions still run there; drop it once everything is in the app.
if [ -n "$HC_TERMINAL_ID" ]; then host=app
elif [ "$HERDR_ENV" = 1 ]; then host=tui
else exit 0
fi
input=$(cat)
pane=$HERDR_PANE_ID term=$HC_TERMINAL_ID

if [ "$1" = blocked ]; then
  message=$(printf '%s' "$input" | jq -r .message)
  # The app gets blocked and its message from Claude itself (OSC 7501).
  [ $host = tui ] && herdr pane report-metadata "$pane" --source user:claude-notify --agent claude --state-label blocked="$message" >/dev/null
  title="needs your permission"
else
  # The last text Claude wrote this turn.
  message=$(tail -n 300 "$(printf '%s' "$input" | jq -r .transcript_path)" |
    jq -rs '[.[] | select(.type == "assistant") | .message.content[]? | select(.type == "text") | .text] | last // ""')
  # ponytail: keyword heuristic on the end of the text; a model call if it misfires often.
  ask='\?|dis-moi|tu (veux|préfères)|confirme|à toi de|ton (choix|go)|tell me|let me know|your call|should i|do you want'
  if printf '%s' "$message" | tail -c 600 | grep -qiE "$ask"; then
    title="asks you"
    message=$(printf '%s' "$message" | grep -iE "$ask" | tail -n 1)
    # The question itself, so the sidebar and the hub board can show it.
    label="❓ $(printf '%s' "$message" | sed 's/^[-*> ]*//; s/\*\*//g' | cut -c1-120)"
  else
    label="✓ finished" title="finished"
  fi
  if [ $host = app ]; then
    # hub.ask for the board; claude.session for /hub hold (claude --resume).
    hc label "$term" "hub.ask=$label" "claude.session=$(printf '%s' "$input" | jq -r .session_id)" >/dev/null
  else
    herdr pane report-metadata "$pane" --source user:claude-turn --agent claude \
      --state-label idle="$label" --state-label done="$label" >/dev/null
  fi
  message=$(printf '%s' "$message" | grep -v '^[[:space:]]*$' | tail -n 1 | cut -c1-200)  # the line shown
fi

# Not for the agent I'm looking at; the click focuses this agent.
if [ $host = app ]; then
  [ "$(herdr-app status 2>/dev/null | jq -r .agent)" = "$term" ] && exit 0
  space=$(hc get "$term" | jq -r '.labels["herdr.space"] // ""')
  name=$(herdr-app ls 2>/dev/null | jq -r --arg s "$space" '.spaces[] | select(.id == $s) | .name')
  group=$term app_id=dev.herdr.app
  focus="$(command -v herdr-app) do agent.focus '{\"terminal\":\"$term\"}'"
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

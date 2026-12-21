// Cmd-click on a Jira or GitHub PR link in a terminal: when it belongs to a hub task started in the
// app, go to that task's agent; otherwise (or from inside that task's own space) open the browser.
import { agents, run, shared } from "herdr";
import { taskOfUrl } from "./logic.js";

export function handleLink({ link, source }) {
  const d = shared("hub.data");
  const task = d && taskOfUrl(d, link.url);
  if (!task?.herdr?.startsWith("sp") || task.herdr === source.space) return "pass";
  const a = agents().find((a) => a.space === task.herdr && a.app === "claude-code");
  run(a ? "agent.focus" : "space.select", a ? { terminal: a.address } : { id: task.herdr });
  return "handled";
}

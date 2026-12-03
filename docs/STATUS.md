# Status and handoff

Where the project stands, why it looks the way it does, and what comes next. Read this first when picking the project up
on a new machine or in a new Claude session: the notes Claude keeps about a project live on the machine, not in the repo,
so anything that matters is written here.

How we work is in [CLAUDE.md](../CLAUDE.md). How to run it is in the [README](../README.md).

## Where it stands

`pnpm war-room` investigates the broken pods in the `shop` namespace with a team that talks only through a board:

```
Triage (code) ──tasks──▶ board (board-mcp) ◀──findings── Logs, Events (models)
                              │
                              └──▶ live view in the browser (http://127.0.0.1:5555)
```

| Done                                                                                          | Not done                                               |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Cluster tools: `list_pods`, `pod_logs`, `get_events` (read-only, input checked)               | Web agent (being designed, see below)                  |
| Skills: loader, `load_skill`, runbooks `oomkilled`, `image-pull-error`, `crashloop-app-error` | Remediator, Reviewer, approval gate (Phase C)          |
| Board: tasks and posts, in memory, served by `board-mcp` over stdio                           | Board in SQLite (postponed, see decisions)             |
| Agents: Triage (code), Logs, Events, with `submit_finding` and one retry                      | Evaluation and chaos runs (Phase D, deliberately last) |
| Live view of the board in the browser                                                         |                                                        |

261 tests, none of which needs a cluster or a model. CI runs typecheck, format check and tests on Node 22 and 24.

## Order of work

1. **Web agent**: still being designed.
2. **Phase C**: Remediator and Reviewer, with an approval button on the live view. The first question is what a fix may
   change in the cluster, since it is the first thing that would write to it.
3. **SQLite** for the board, when something has to survive a restart (the approval gate, or viewing past incidents).
4. **Phase D, last**: an evaluation script that runs the team several times and counts, per pod, whether the task closed
   with the right cause; then chaos runs with new kinds of breakage. All prompts and runbooks were tuned on the same three
   pods, so this is where we find out how general they are.

## The web agent: the open design discussion

Nothing is built. What was settled in discussion:

- **It adds little for the current pods**, whose errors explain themselves. Add a fourth broken pod to
  `cluster/broken.yaml` with a cryptic message (for example nginx logging `bind() to 0.0.0.0:80 failed (13: Permission
denied)`), or there is nothing to test it on.
- **When it runs:** when a finding quotes an error that no runbook explains. Not when the logs were unreadable, because
  then there is no text to search for. Proposed: `submit_finding` gets an optional field, such as `needsLookup`, holding
  the error text to search for. The agent that read the error knows best whether it understood it. The alternative,
  creating a web task whenever no skill was loaded, was judged too broad.
- **Its own server:** `web-mcp` over stdio like `board-mcp`, with one tool, `web_search(query)`, returning a few titles,
  links and snippets. No full pages for now.
- **Security:**
  - The query holds only the quoted error text, never pod names, namespaces or internal hostnames. Code strips obvious
    identifiers, and the prompt says to search the message, not the incident.
  - Web text is untrusted. Results are cut short and marked as untrusted. A web result is posted as a `hypothesis`, never
    as a `finding`, and Phase C must not act on it without a person.
- **Open decisions:** the search provider (needs an API key; Brave Search or Tavily have free tiers), or start with a fake
  `web_search` that returns fixed results, so everything can be built and tested first. The fake first was suggested.

## Decisions and why

| Decision                                                                       | Why                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No agent framework; the loop is hand-written                                   | the project is for learning and for the portfolio                                                                                                                                                         |
| **Triage is code, not a model**                                                | a model gave tasks to healthy pods and made up an exit code (`0` for a pod that never ran). Which pods are unhealthy, and which have logs, are facts in the pod summary. Models are for reading evidence. |
| Agents are data (`WorkerAgent`: name, prompt, cluster tool) served by one loop | adding an agent is one entry, and a missing field is a type error                                                                                                                                         |
| A model finishes a task with `submit_finding`, which also completes the task   | "a post exists" proved nothing. The tool's fields (cause, evidence, not visible) must all be present.                                                                                                     |
| A task without a result stays `inProgress` and gets one more try               | no silent "done"                                                                                                                                                                                          |
| The model never supplies its own agent name or task id                         | fixed by code when the tool is created, so a model cannot post as someone else                                                                                                                            |
| **Thinking is on** for the model (`think: true` in `team.ts`)                  | `llm-kit` turns it off by default, and `qwen3.5:9b` then returned an empty reply instead of a tool call on some tasks. Reproduced directly against Ollama.                                                |
| `pod_logs` falls back to the current log when the previous one is gone         | when a container has just terminated, the previous run's log is already deleted and the error is in the current one                                                                                       |
| The board is its own program (`board-mcp`), used through the `Board` interface | the same tests run against the memory board and the MCP board                                                                                                                                             |
| stdio transport for `board-mcp`                                                | one script holds all agents, so one child process is enough. HTTP when something else must connect.                                                                                                       |
| SQLite postponed                                                               | nothing needs the board to outlive a run yet. `Board` is the interface to implement; keep Postgres possible later.                                                                                        |
| The view server is a function taking a `Board` (`startViewServer`)             | it can move into a standalone program later without a rewrite                                                                                                                                             |
| Kubernetes access goes through one function (`kubectl.ts`)                     | allowlist `get`, `logs`, `describe`, `events`; no shell; the context is always given                                                                                                                      |

## Where things are

| Path                     | What                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| `src/team.ts`            | the `pnpm war-room` script: starts the board and the view, runs Triage, then each model agent    |
| `src/investigate.ts`     | the older single-agent version, kept for comparison (`pnpm investigate`)                         |
| `src/agents/`            | the loop, Triage (code), the Logs and Events prompts, the worker list, the retry                 |
| `src/board/`             | the `Board` interface, the memory board, the tools given to models, the terminal view            |
| `src/mcp/`               | `board-server.ts` (tools), `board-main.ts` (the process), `board-client.ts` (a `Board` over MCP) |
| `src/k8s/`               | `kubectl` wrapper and the three cluster tools                                                    |
| `src/skills/`, `skills/` | the loader and `load_skill`; one folder per runbook                                              |
| `src/view/`              | the live view: `server.ts` and `index.html`                                                      |
| `cluster/`               | the manifests for the healthy and broken pods                                                    |

## Things that are easy to trip over

- **`pnpm team` is a pnpm command**, not our script, which is why the script is called `war-room`.
- **The cluster context (`war-room`), the namespace (`shop`) and the view port (5555) are constants in `src/team.ts`.**
- **Pod restart counts grow** while a cluster runs, so numbers in old output differ from yours.
- **`pod_logs` sometimes returns "unable to retrieve container logs"** for the previous run. It is handled (fallback, then
  an error the model reports), and is how the cause ends up "not determined" for a pod whose logs are gone.
- **The model varies between runs.** One run proves little. Prompt and runbook changes were judged by one or two runs
  for a long time, which is why the evaluation script exists on the list.
- **Only `qwen3.5:9b` through Ollama has been tried.**
- `.claude/` and `skills-lock.json` are not tracked on purpose.
- The first project, before the restart, is kept as the tags `v0-reference` and `v0-main` (`git show v0-main:<path>`).
  Check `git tag` on a new clone: `v0-reference` was created locally and may need `git push origin v0-reference`.

## Continuing in a new Claude session

Start with: "Read CLAUDE.md and docs/STATUS.md, then continue with <the next item in Order of work>." Work on a branch
from `main`, and open a pull request. CI runs on pull requests.

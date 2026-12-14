# Status and handoff

Where the project stands, why it looks the way it does, and what comes next. Read this first when picking the project up
on a new machine or in a new Claude session: the notes Claude keeps about a project live on the machine, not in the repo,
so anything that matters is written here.

How we work is in [CLAUDE.md](../CLAUDE.md). How to run it is in the [README](../README.md).

## Where it stands

`pnpm war-room` investigates the broken pods, and the Services with no pods behind them, in every namespace that is not a
system one, with a team that talks only through a board:

```
Triage (code) ──tasks──▶ board (board-mcp) ◀──findings── Logs, Events, Services (models)
                              │  ▲
        lookup tasks (code) ──┘  └── hypotheses ── Web (model, Brave Search)
                              │  ▲
  remediation, review tasks ──┘  └── proposals ── Remediator, verdicts ── Reviewer (models)
                              │
                              └──▶ page in the browser (http://127.0.0.1:5555): Stop, Rescan, the command to copy
```

| Done                                                                                | Not done                                           |
| ----------------------------------------------------------------------------------- | -------------------------------------------------- |
| Cluster tools: `list_pods`, `pod_logs`, `get_events`, `get_workload`, `get_service` | Evaluation expectations for the newer failures     |
| 12 skills                                                                           | Chaos runs, and comparing models                   |
| Board over MCP, one SQLite file for each run; `--list-runs`, `--replay`             | A picker for earlier runs on the page (not wanted) |
| Agents: Triage (code), Logs, Events, Services, Web, Remediator, Reviewer            | Fixes for init containers (they end as manual)     |
| Tasks of one agent run in parallel                                                  | Applying a fix from the project (deliberately not) |
| Init containers: diagnosed                                                          |                                                    |
| Page: Problems, Skills, Tools, Agents, Info; Stop and Rescan                        |                                                    |

The tests need no cluster, model or network. CI runs typecheck, format check and tests on Node 22 and 24.

## Latest work (2026-12-14)

- **The page was rebuilt** around a top bar (Problems, Skills, Tools, Agents, Info) with a grouped list on the left. The
  token and the approval step were removed earlier (see below).
- **New skills:** `permission-denied`, `not-ready`, `bad-command`, `volume-mount`, `dependency-unreachable` and
  `service-no-endpoints`. Each picked correctly on a broken pod or Service in `cluster/`. None is in `pnpm eval` yet.
- **Skill choice:** the Logs agent reads the logs first and must load a skill before submitting. Without "must" it skipped it.
- **A program that could not be started** (`StartError`) has no log, so Triage gives it to the Events agent.
- **Init containers:** Triage reports the one a pod is stuck on, not the containers waiting for it.
- **Services with no endpoints:** code finds a Service whose selector matches no running pod; one whose pods exist and are
  unready is left to the pod investigation. The Services agent compares labels. It has its own agent, so that no agent holds
  tools it does not need. On the page it is listed as `service/<name>`.
- **Rescan** is a new run on a new board and file, behind a swappable board so the view server is unchanged. **Stop** lets
  running tasks finish. Both are POSTs that need a header another origin cannot send, and the server's own host name.
- **Test workloads:** `cluster/more-failures.yaml`, in the `lab` namespace.

## Order of work

1. **Evaluation:** add the failures in `cluster/more-failures.yaml` and `ledger`'s new skill to the expectations, then run
   `pnpm eval`. The Logs prompt and many skills changed since the last scored runs.
2. The items under "Where evaluation and web tuning stand", then chaos runs with new kinds of breakage.

## The page, third version: a timeline

The second version did not make clear how a task was progressing or what the suggested fix was. Three mockups were
compared (timeline, answer first, live board) and the timeline was chosen.

- **Each pod says what it needs:** "Approve the fix", "Run the command", "Fix by hand", "Reviewing" or "In progress", on
  its card and in the list.
- **One step for each agent,** in order, then the engineer's step with the Approve button.
- **The server writes the words** (`src/view/timeline.ts`, `addTimeline`), and the page only draws them.
- **Limit:** a pod with no proposal stays "In progress" until the whole run ends, since a proposal could still come.
- **Checked** on a saved run, in dark mode at 800 px. Not on a live run, in light mode or with an approval click.

## The token and the approval step were removed

Nothing in the project runs a command, so approving only revealed text the engineer still had to copy and run. The page now
shows the command for any proposal the reviewer passed; a blocked or unreviewed one gets none. `approve.ts`, `session.ts`,
the per-run token and the `approved` state are gone, and the server accepts only `GET`. The Phase C notes below describe the
earlier design where they speak of approval.

## Phase C: proposals and approval (built, run once end to end)

The goal is a proposed fix that nothing applies until a person approves it. What was decided:

- **This project never changes the cluster.** The writer stays out: `kubectl.ts` stays read-only and nothing is added to
  it. A fix is a proposal, and approving it shows the `kubectl` command for the engineer to copy and run.
- **A model never types a command.** The Remediator fills in a structured proposal: the namespace, the Deployment, a
  summary, the reason, the risk, and one change from a short list (set an image, set a memory limit, or `manual` for
  anything that needs a person to decide, such as a value nobody can invent). Every field is checked against a strict
  pattern, and code builds the command from them. The context in the command is quoted for a shell if it needs it.
- **A proposal is posts on the board, as decisions.** The board's `decision` post type was unused until now. The Remediator
  posts the proposal, the Reviewer posts its verdict, and the page posts the approval as the author `engineer`. A model
  cannot post as `engineer`, because an agent's name is fixed by code when its tools are made. The page works out the
  proposal's state from the posts.
- **The Reviewer can block.** It is a second model that reads the proposal and the evidence and says `ok` or `block`, with
  reasons. A blocked proposal cannot be approved: the server refuses it, not only the page, and the page shows the
  reasons. The engineer can still make the change by hand with `kubectl`, outside the project.
- **Approval is a button on the page, with a token for each run.** The page has only ever read. A localhost page can be
  called by any website open in the same browser, so the approval request needs a secret that only this run knows: it is
  generated when the script starts and printed in the terminal link. The server also checks the request's `Host` and
  `Origin` headers.
- **The command is hidden until approval.** That is friction, not security: the board is local, and anyone who can reach it
  can read the post.

### What was built, and what changed on the way

Built in this order, tests first: the proposal and its command (`src/remediation/proposal.ts`); the pod's owner in the pod
summary, written into the Triage task, so a proposal can name the Deployment; the Remediator (`get_workload`,
`propose_fix`, `createRemediationTasks`); the Reviewer (`submit_review`, `createReviewTasks`); `proposalStatuses`
(`src/remediation/status.ts`) and `POST /api/approve` (`src/view/approve.ts`); the proposal panel on the page.

- **The owner comes from the pod alone.** A Deployment owns a pod through a ReplicaSet named `<deployment>-<hash>`, and the
  pod has the hash as its `pod-template-hash` label, so the Deployment is the ReplicaSet's name without the hash. Where
  that does not hold, the owner stays a ReplicaSet, and nothing is guessed. Proposals exist only for Deployment-owned pods.
- **Flat tool fields, because a small model could not do the nested form.** The first `propose_fix` took a nested
  `change` object. In the first real run the remediator never delivered: it sent `change` as a string, and repeated the same
  call until it ran out of steps (`max iterations reached`), twice for each of six tasks. The tool now takes `action`,
  `container`, `memory` and `image`, builds the change itself, and says what is missing or does not belong. An empty field
  counts as not given. The remediator then delivered in two steps. A failed run prints no transcript, so the way to see
  this was to replay one task by hand and print every step.
- **A proposal's summary is the change, not the problem.** The first proposals said "the container was OOMKilled", which is
  the reason. The prompt now asks for "Raise the memory limit of recommender from 64Mi to 256Mi".
- **A manual proposal is not reviewed and cannot be approved.** It has no command, so there is nothing to block or run.
- **No verdict, no approval.** A proposal the reviewer gave no verdict for cannot be approved. Safe, but if the reviewer
  gets no result the engineer must work the command out by hand, since it is hidden.
- **A proposal is a card's own panel, not a task panel.** The remediator's and the reviewer's tasks are left out of a pod's
  task panels. The page shows the proposal, worked out by `proposalStatuses`, once for the pod.
- **Where proposals are worked out.** `proposalStatuses` reads the board and gives each proposal one of `awaiting_review`,
  `blocked`, `ready`, `approved` or `manual`, and the command only for `approved`. The command is never stored on the
  board: it is worked out when `/api/pods` is asked for it. A review task names its proposal with a line
  `Proposal task: <id>`, which is how a verdict is matched to it.
- **The approval request is the one that changes anything.** It needs the token in the `x-approval-token` header, the
  server's own `Host` and `Origin`, a JSON body of exactly `{"proposalTask": "<id>"}` of at most 1 KB, and a proposal in
  the `ready` state, in that order, and it checks who is asking before it reads the body. Approving twice is the same as
  once. The token is 16 random bytes in hex, made when the script starts and printed in the terminal link. The page takes
  it out of the address bar and keeps it in memory only.
- **A reload does not lose the token.** The first visit with the token sets a session cookie (`src/view/session.ts`,
  HttpOnly, SameSite=Strict, no Max-Age, for this server's own Host only). A later visit to `/` with the cookie and no token
  is redirected to `/?token=...`, and the page takes the token out of the address bar again, so the page itself needed no
  change. The cookie does not approve anything: approving still needs the token in a header. Cookies are per host and not
  per port, so a cookie from an earlier run is simply wrong for the next one and is ignored.
- **A bug the tests missed: the terminal link returned 404.** The routes matched `/` exactly, so `/?token=...` was Not Found.
  It showed only in a browser. Every path now ignores a query, with tests.
- **A task the board calls in progress is not always working.** When an agent got no result, its task stays in progress.
  The page showed it as working next to the agent that was really working. The server now knows which task the run is on,
  and any other in-progress task, or all of them once the run has finished, is shown as "no result".

### After the first full run: two changes

Both came from questions about that run (why one agent at a time, why slow, why the remediator was not a task).

- **The remediator's and the reviewer's tasks count on the page.** They had been left out of a pod's tasks, so the tile said
  "9 / 9 done" while the remediator was still working, and a remediator or reviewer task that got no result was invisible.
  `buildPodViews` now includes them: they are steps in the pipeline, they count in a pod's tasks and in the scopes, they can
  be waiting, working, done or stalled, and a pod is not done until they are. A delivered proposal or verdict has the kind
  `proposal` or `review` and gets **no panel** (the pod's proposal panel is for it), while one that has not delivered, or
  got no result, is drawn as a pending panel like any other task. The pod's facts are read from the Logs or Events task.
- **The remediator is asked only when a command could fix the pod.** Only a memory limit and an image can become a command, and
  the pod's facts say whether either fits: a memory kill (`OOMKilled`, or exit code 137), or an image problem
  (`ImagePullBackOff`, `ErrImagePull`, `InvalidImageName`). Any other cause is an application error, and no command fixes
  it, so code makes no task. In the sample that took the remediator from 6 runs to 2, and it would not have made the
  `gateway` proposal that the reviewer had to block. The cost: `ledger`, `checkout` and `notifier` no longer get a `manual`
  proposal, so those cards have no proposal panel.

**Speed, in short.** One agent works at a time, and runs up to 2 of its tasks together (`WAR_ROOM_PARALLEL`,
`src/agents/parallel.ts`). Almost all the time is the local model: thinking is on (`think: true`, which we needed), each run
is 2 to 4 calls that re-send the whole conversation, and a task with no result is tried twice. Measured with
`scripts/parallel-probe.ts` (`qwen3.5:9b`, two 200-token requests): 16.0 s on 1 slot, 10.6 s on 2 (`OLLAMA_NUM_PARALLEL=2`),
so 1.57x for two requests. Whole runs are timed under "Order of work".

**First full run (minikube, `shop` and `billing`):** no task was left without a result. The remediator proposed a memory limit
of 256Mi for `recommender` and an image fix for `payments`, and the reviewer said `ok` to both. For `gateway` it proposed
the image `nginx:1.27-alpine`, which the Deployment already uses, and the reviewer **blocked** it, quoting the workload. For
`ledger`, `notifier` and `checkout` it chose `manual`. The approve click itself was not made in that run.

**Limits and open points:** only a memory limit and an image can become a command, so most causes end as manual advice. The
reviewer is the same small model as the remediator. Nothing checks the proposed value (256Mi is a guess), and an approval is
only recorded in memory, so it is lost when the script stops (SQLite is first in the order of work).

## Scanning the cluster and the live view

Built and run once against minikube with `shop` and `billing` (`cluster/billing.yaml`: a healthy `invoices`, a crashing
`ledger` and `notifier`, which cannot pull its image). What was decided:

- **One board for the whole scan.** The cards are independent, and one page shows the whole cluster. Task text already
  starts `Namespace: X, Pod: Y`, so a task knows where it belongs.
- **System namespaces are skipped, and there is no namespace flag.** Anything starting with `kube-` is left out, a prefix
  Kubernetes reserves. `default` is scanned. Every other namespace is scanned, so the only choice a user makes is the
  context. Scanning `kube-system` would add many unhealthy pods that no runbook covers, each costing a model run.
- **Triage runs once per namespace, one after another,** then the agent loop works through whatever is on the board, as
  before (`src/agents/scan.ts`). A namespace that cannot be listed is reported in its entry and skipped; the script stops
  only when none could be scanned, or when the namespaces cannot be listed at all, and then it closes the view and the
  board process first.
- **A pod is its namespace and its name together.** `createLookupTask` used to match existing lookups with
  `description.includes(pod)`, which would have merged two namespaces' pods of the same name and also a pod whose name
  only starts like another's. It now reads the namespace and pod from each task's header and compares both exactly.
- **The server writes the header's words, and the page only draws them.** `describeRun` (`src/view/header.ts`) turns the
  run (context, model, status, the agent working, the scans) into the headline, the pod counts, the state and a line for
  each namespace. The server returns it at `/api/run` and the script updates it as it goes (`view.update`). The page runs
  in a browser and the project has no browser tests, so keeping the words in TypeScript is what makes them testable.
  The page's own tests are string checks, and its looks were checked by opening it, in light and dark.
- **A hypothesis is drawn apart from a finding:** a dashed bar and the label "unverified: from a web search".

### The page, second version

The first page had a card for each task, so a pod with a finding and a lookup showed up twice, and nothing said which
cluster, version or namespace it was looking at. It was designed first as a clickable mockup, then built:

- **A sidebar with the cluster and the namespaces,** and one card for each pod in the main area. Choosing "All
  namespaces" or one namespace changes the summary tiles, the filter counts and the cards. The choice lives in the
  address (`#shop`).
- **The server groups the board and writes the words, as for the header.** `buildPodViews` (`src/view/pods.ts`) groups
  tasks by namespace and pod, reads the facts (reason, last reason, exit code, restarts) from the task Triage wrote and
  the cause or the hypothesis from each task's post, and says what state the pod is in. `summarizeScopes` works out the
  numbers and the badge for "All namespaces" and for each namespace. The page reads them from `GET /api/pods`, and
  `/api/run` carries the cluster words. `/api/board` is unchanged.
- **The cluster is read with two calls that need no new permission in the code:** `kubectl get --raw /version` and
  `kubectl get nodes -o json` (`src/k8s/cluster.ts`), both with the allowed `get` verb. Each is read on its own and
  `getClusterInfo` never throws: a user may be allowed to read the version and not to list nodes, so what could not be
  read is left out and explained in the panel.
- **The top block is pinned.** The title, the four summary tiles and the filters stay in view with a solid background
  while only the pods scroll (`position: sticky`). It takes about 290 px, which is a lot of a short window, so a more
  compact version (pin only the title and the filters) is the first thing to try if it feels heavy. On a narrow screen
  (under 860 px) it is not pinned: the sidebar is above the content there, and a pinned block would leave little room.
- **Dropped:** a line for each node (`minikube · control-plane`). With one node it told the reader nothing, and "1 / 1
  ready" says what matters. The roles are still read. The sidebar's footer (the model and the start time) went too: the
  model is now the line under the context, and the start time is still in `/api/run` as `startedAt`, not drawn.
- **Tested without a browser:** the grouping, the scopes, the cluster parsing, the header words and the endpoints have
  tests. The page's own tests are string checks. Its looks were checked in the browser pane, against sample data and
  against a real run of the team on minikube, in light and dark.

**Real run:** three namespaces (`billing`, `default`, `shop`), 9 pods checked, 6 unhealthy, 6 tasks closed, and 3 lookups
closed with a hypothesis (`billing/ledger`, `shop/checkout`, `shop/gateway`). The header followed the run: logs, then
events, then web, then finished. It took about four minutes. One gap showed: the `ledger` log line is `could not connect
to ledger-db:5432`, and the search for it included `ledger-db:5432`. The original web agent design said code would strip
internal hostnames, and that had never been built. It is now (see "Search text privacy").

## Search text privacy

The text sent to Brave is a log line, and a log line can name things that only mean something inside the cluster. The
first real run with `billing` sent `ledger-db:5432`. `removeInternalNames` (`src/web/lookup.ts`) now takes out three
kinds of text, and `lookupQuery` applies it after the timestamp, process ids and pod name and before the length limit:

- **host and port pairs:** `ledger-db:5432`, `redis-master:6379`, `registry.example.com:443`. A public host with a port is
  removed too, because the rule cannot tell public from internal.
- **cluster DNS names,** with a port if they have one: `*.svc`, `*.svc.cluster.local`, `*.pod.cluster.local`,
  `*.cluster.local`.
- **IPv4 addresses,** with a port if they have one.

What is left is tidied (`could not connect to ledger-db:5432: connection refused` becomes `could not connect to:
connection refused`), and text with none of them comes back unchanged. If nothing is left, there is nothing to search for
and no lookup is made. The names are **removed, not replaced** by a word, so the search gets no word that was not in the
log.

**Limits, all pinned by tests or noted here:** a bare service name with no port (`could not resolve ledger-db`) and a
two-part name (`ledger-db.billing`, which looks like `github.com`) are not recognised and are still sent. The rule is also
too keen in two places: a short image tag such as `redis:7`, and any `word:123` pair such as `status:404`, look like a
host and a port and are removed. Image tags with a dot or a dash after the number (`nginx:1.27-alpine`) are kept. A list
of the cluster's own service and namespace names would close the first gap, and was not built.

## The web agent: how it works

Built and run once against minikube. Settled in discussion, and what was built:

- **A fourth broken pod,** `gateway` in `cluster/broken.yaml`: nginx as a non-root user, logging `mkdir()
"/var/cache/nginx/client_temp" failed (13: Permission denied)`. The other pods' errors explain themselves, so there
  was nothing to look up before it. (The first idea was a `bind()` error. The real log showed the `mkdir()` one first.)
- **When it runs is decided by code, not by the model.** A model asked "did you understand this error?" would nearly
  always say yes. `lookupQuery` (`src/web/lookup.ts`) says a lookup is wanted when the task's pod crashed on its own
  (last reason `Error`, exit code not 137) and the finding's evidence quotes a log line. `createLookupTask`
  (`src/agents/lookup.ts`) then puts a task for `web` on the board, once per pod. The earlier idea of an optional
  `needsLookup` field in `submit_finding` was dropped for this reason.
- **A plain tool, not a `web-mcp` server.** `board-mcp` is a server because it holds state and rules and has several
  users, including tests that run against two implementations. A search has no state and one user, so a server would add
  a process and a client for nothing. `braveSearch` takes `fetch` as a parameter, so it can move behind MCP later.
- **No fake search.** The tests use one recorded real Brave response (`test/fixtures/brave-search.json`), so they need
  no network or key.
- **The query is fixed by code.** The lookup task's text holds the pod name and the cleaned error line. Code reads the
  line back (`queryFromLookupTask`) and creates `web_search` with it, so the model calls it with no input. The pod name
  is in the task so the board shows the lookup with its pod, but a model cannot copy it into a search.
- **It posts a hypothesis,** with `submit_hypothesis` (explanation and not verified). Web text is untrusted, so
  nothing may act on it without a person.
- **The links are attached by code.** In the second run the model copied a Stack Overflow link with a digit missing, and
  a wrong link looks like a real one. So the post's evidence is the links of the results the search returned (the three
  the model was shown, whole links only, within 500 characters). `submit_hypothesis` is refused until `web_search` has
  run.
- **A missing `BRAVE_API_KEY` is an error,** thrown when the workers are created, before any agent starts.

**First real run:** both lookups closed with a hypothesis and real source links. `checkout` (`DATABASE_URL is not set`)
got a harmless general explanation. `gateway` is the weak one: the hypothesis blamed directory permissions and gave
`chown` and `chmod` fixes, although the prompt says to give none, and it did not name the non-root user, which the
results mention. The prompt was then tightened: no commands, paths or settings even if every result gives one, and
list each possible cause instead of picking one. In a second run the fixes were gone, but the non-root cause was still
missing, and the model had dropped a digit from a link (see above). One run on one pod proves little, and tuning the
prompt on `gateway` alone is the trap described under "Things that are easy to trip over", so more tuning belongs with
the evaluation runs in Phase D. The query sent to Brave was not logged in either run. The code and its tests guarantee
it, but nobody has seen the request.

## Decisions and why

| Decision                                                                                         | Why                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No agent framework; the loop is hand-written                                                     | the project is for learning and for the portfolio                                                                                                                                                         |
| **Triage is code, not a model**                                                                  | a model gave tasks to healthy pods and made up an exit code (`0` for a pod that never ran). Which pods are unhealthy, and which have logs, are facts in the pod summary. Models are for reading evidence. |
| Agents are data (`WorkerAgent`: name, prompt, tools built per task) served by one loop           | adding an agent is one entry, and a missing field is a type error. Tools are built for each task, so the task id is fixed in them.                                                                        |
| A model finishes a task with `submit_finding`, which also completes the task                     | "a post exists" proved nothing. The tool's fields (cause, evidence, not visible) must all be present.                                                                                                     |
| A task without a result stays `inProgress` and gets one more try                                 | no silent "done"                                                                                                                                                                                          |
| The model never supplies its own agent name or task id                                           | fixed by code when the tool is created, so a model cannot post as someone else                                                                                                                            |
| **Thinking is on** for the model (`think: true` in `war-room.ts`)                                | `llm-kit` turns it off by default, and `qwen3.5:9b` then returned an empty reply instead of a tool call on some tasks. Reproduced directly against Ollama.                                                |
| `pod_logs` falls back to the current log when the previous one is gone                           | when a container has just terminated, the previous run's log is already deleted and the error is in the current one                                                                                       |
| The board is its own program (`board-mcp`), used through the `Board` interface                   | the same tests run against the memory board and the MCP board                                                                                                                                             |
| stdio transport for `board-mcp`                                                                  | one script holds all agents, so one child process is enough. HTTP when something else must connect.                                                                                                       |
| SQLite postponed                                                                                 | nothing needs the board to outlive a run yet. `Board` is the interface to implement; keep Postgres possible later.                                                                                        |
| The view server is a function taking a `Board` (`startViewServer`)                               | it can move into a standalone program later without a rewrite                                                                                                                                             |
| The web agent runs after Logs and Events, and its tasks are made by code, not by a model         | the loop gives each agent its open tasks in order, so the lookup tasks the first two create are waiting when it starts. Code decides because a model would say it understood every error.                 |
| The project never changes the cluster: a proposal, a review, an approval, then a command to copy | `kubectl.ts` stays read-only, so no code path can write. The engineer decides and runs it, and the gate is a person.                                                                                      |
| A model fills in fields, code writes the command                                                 | a model that can type a command can type a delete. Each field is checked against a strict pattern.                                                                                                        |
| Flat fields for `propose_fix`, not a nested change                                               | a 9B model sent the nested object as a string and never delivered. Flat fields are easy for it, and code builds the change.                                                                               |
| Approval needs a per-run token, a Host and an Origin check, JSON and a ready proposal            | a page on localhost can be called by any website open in the same browser. The request that changes something must prove it comes from this page.                                                         |
| One board for every namespace, system namespaces (`kube-*`) skipped, no namespace flag           | one page shows the whole cluster, and every choice the user could make about which namespaces is a way to run the wrong scan. `kube-` is a prefix Kubernetes reserves.                                    |
| Kubernetes access goes through one function (`kubectl.ts`)                                       | allowlist `get`, `logs`, `describe`, `events`; no shell; the context is always given                                                                                                                      |

## Where things are

| Path                     | What                                                                                                                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/war-room.ts`        | the `pnpm war-room` script: starts the board and the view, runs Triage, then each model agent                                                                                                                                                                                  |
| `src/args.ts`            | parses `--context` (required) and `--verbose` for both scripts                                                                                                                                                                                                                 |
| `src/investigate.ts`     | the older single-agent version, kept for comparison (`pnpm investigate`)                                                                                                                                                                                                       |
| `src/agents/`            | the loop, Triage (code), `scan.ts` (Triage for each namespace), the worker prompts (`logs.ts`, `events.ts`, `web.ts`, `remediator.ts`, `reviewer.ts`), `roster.ts` (the workers and their tools), the tasks code makes (`lookup.ts`, `remediation.ts`, `review.ts`), the retry |
| `src/remediation/`       | `proposal.ts` (a proposal, its checks and its command), `tools.ts` (`propose_fix`), `review.ts` (`submit_review`, the verdict), `status.ts` (where a proposal stands, and the approval)                                                                                        |
| `src/web/`               | `braveSearch`, the `web_search` tool, and `lookupQuery` (when to search, and for what)                                                                                                                                                                                         |
| `src/board/`             | the `Board` interface, the memory board, the tools given to models, the terminal view                                                                                                                                                                                          |
| `src/mcp/`               | `board-server.ts` (tools), `board-main.ts` (the process), `board-client.ts` (a `Board` over MCP)                                                                                                                                                                               |
| `src/k8s/`               | `kubectl` wrapper, the three cluster tools, `namespaces.ts` (which to scan) and `cluster.ts` (version and nodes)                                                                                                                                                               |
| `src/skills/`, `skills/` | the loader and `load_skill`; one folder per runbook                                                                                                                                                                                                                            |
| `src/view/`              | the live view: `server.ts`, `header.ts` (the cluster and run words), `pods.ts` (a card for each pod, and the namespaces), `timeline.ts` (a pod's steps and what it needs), `proposals.ts` (a pod's proposal as the page draws it) and `index.html`                             |
| `cluster/`               | the manifests: `healthy.yaml` and `broken.yaml` (shop), `billing.yaml` (a second namespace)                                                                                                                                                                                    |

## Things that are easy to trip over

- **`pnpm team` is a pnpm command**, not our script, which is why the script is called `war-room`.
- **The cluster context is `--context <name>`, or `KUBE_CONTEXT` in `.env` when the flag is left out (parsed in `src/args.ts`; the flag wins, and with neither the script stops). There is no namespace flag: every namespace that does not start with `kube-` is scanned (`src/k8s/namespaces.ts`, `src/agents/scan.ts`). The view port (5555) is a constant in `src/war-room.ts`.**
- **Pod restart counts grow** while a cluster runs, so numbers in old output differ from yours.
- **`pod_logs` sometimes returns "unable to retrieve container logs"** for the previous run. It is handled (fallback, then
  an error the model reports), and is how the cause ends up "not determined" for a pod whose logs are gone.
- **The model varies between runs.** One run proves little. Prompt and runbook changes were judged by one or two runs
  for a long time, which is why the evaluation script exists on the list.
- **Only `qwen3.5:9b` through Ollama has been tried.**
- **The script opens the view in the browser itself, with the `?token=` link** (`src/view/open.ts`: `open` on a Mac,
  `xdg-open` on Linux, the URL handler on Windows; it opens nothing but the view's own address and never goes through a
  shell). `--no-open` or `WAR_ROOM_OPEN=0` turns it off. A reload keeps working (a session cookie, see Phase C). A new tab or
  another browser needs the link in the terminal. Approving only records the decision in memory: it runs nothing.
- **`BRAVE_API_KEY` lives in `.env`** (untracked), loaded by `--env-file-if-exists=.env` in the `war-room` script. Without it the
  script stops with an error. Each lookup costs one Brave query, and the quoted log line leaves your machine.
- `.claude/` and `skills-lock.json` are not tracked on purpose.

## Continuing in a new Claude session

Start with: "Read CLAUDE.md and docs/STATUS.md, then continue with <the next item in Order of work>." Work on a branch
from `main`, and open a pull request. CI runs on pull requests.

## SQLite board (branch `sqlite-board`)

- The board is kept in one SQLite file per run in `runs/` (`node:sqlite`, WAL, one file named by start time); `board-mcp` takes the
  path as its argument. The run's header information is saved in the same file, through a second connection from the script.
- `--list-runs` and `--replay <file>` need no cluster, model or context. A replayed run opens the file read-only and refuses approvals (409).
- Not done: a picker for earlier runs on the page.

## Pod logs from all containers (branch `pod-logs-all-containers`)

- `pod_logs` asks the cluster for the pod's container names (checked as Kubernetes names), then reads each one with `-c <name>`.
  Each section is labeled `=== container: <name> ===` and cut to its own size. The previous-log fallback works per container,
  including a container that never restarted (kubectl fails with "previous terminated container ... not found": seen on a real cluster).
  One container's error stays in its section; the tool fails only when no container has a log.
- `cluster/multi.yaml`: a pod with a healthy `web` container and a crashing `sidecar`. The logs agent prompt now says to base the finding on the failing container and name it.
- Init containers were added later (see "Latest work"). Not done: checking that the model names the right container (belongs to the evaluation harness).

## Code checks in the reviewer (branch `reviewer-code-checks`)

- `src/remediation/checks.ts`: `checkProposal` compares the proposal with the Deployment as it is when the review is submitted:
  the container exists, a memory limit is higher than the current one (quantities are compared, not text), an image differs
  from the current one, and the Deployment is the one the proposal names. `applyChecks` turns a failed check into a block
  (problems first in the reasons, the model's text after, within 500 characters). `proposalChecker` finds the proposal on the
  board by the review task, reads the Deployment, and fails closed when either cannot be done.
- `submit_review` takes `checks`; the model cannot approve past them. The proposal has no "current value" field, so that check
  is covered by the current limit and image read from the cluster.
- A cluster read that fails blocks the proposal (stated in the reasons); a transient kubectl error therefore blocks it for good.

## Evaluation harness (branch `eval-harness`)

- `src/eval/score.ts` (tested): `scoreBoard` takes one run's board and the expectations and gives, per pod, which checks passed:
  `found`, `investigated` (every task of the pod done), `cause` (a finding's cause has one of the keywords), `proposal` (the
  expected action and container, or none), `review` (the expected verdict, only when one is given); a healthy pod has
  `leftAlone`. `summarize` counts over runs, `formatReport` writes the table, `scoreRunFiles` reads saved runs read-only.
- `src/eval/expectations.ts`: what should happen for each pod of `cluster/` (shop and billing). Cause keywords are guesses for
  gateway, ledger, payments and notifier: adjust them after the first real runs.
- `pnpm eval --runs N --context <name>` runs `war-room` N times (with `--no-open --exit-when-done`; each run is saved in
  `runs/`), then reports. `pnpm eval --score runs/a.db runs/b.db` reports on saved runs.
- Not done: comparing models; chaos runs.

## Where evaluation and web tuning stand (end of day)

- **Baseline and re-evals** (5 runs each, `pnpm eval`): every check passes 5/5 except gateway's `hypothesis`, which is 0/5. With the three
  new skills (probe-failure, unschedulable, missing-config) and 11 pods, still the same. The checks are keyword based, so the scores
  saturate: they guard against regressions more than they measure quality.
- **A prompt line that failed:** "be specific, use the words the results use" did not move gateway and made `noFix` fall from 5/5 to
  1/5 (the model wrote "missing chown commands" as a cause). It was taken back. `noFix` also counts a cause mention of `chown` as a fix.
- **Why gateway's hypothesis is 0/5:** the model is shown only 3 Brave results (`MAX_RESULTS` in `src/web/tools.ts`), and their snippets
  are all about ownership and permissions. "Non-root" is in results #4, #6, #10 and #11 of 20, which it never sees.
- **Next, when there is time:** try `MAX_RESULTS = 6` (the links the code attaches are the first three: that rule and its test change)
  and run 5 evaluation runs; watch `noFix`. Other open items: give restarting pods an events task so `probe-failure` can be confirmed;
  `commandCouldFix` treats any exit code 137 as a memory kill, even without `OOMKilled`; stricter checks and a model comparison.
- `runs/` keeps the saved runs in folders (`baseline`, `after-prompt`, `one-run`); it is not tracked.

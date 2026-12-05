# k8s-war-room

## The problem

When a pod breaks in Kubernetes, the engineer on call has to find out why. That means checking several places and
putting the evidence together: the pod's state, its logs, the cluster events, sometimes a web search for the error.
For example, `checkout` shows `Error` and its logs say `DATABASE_URL is not set`, while `recommender` shows
`CrashLoopBackOff` but was really `OOMKilled`, which only the last termination state reveals.

k8s-war-room does that investigation with a team of agents. It hands the engineer the likely cause and the evidence for
it. The goal is to also propose a fix, with nothing changing in the cluster until the engineer approves it.

**Where it stands:** the investigation works, with agents that communicate through a board served over MCP. It scans
every namespace of the cluster that is not a system one. When the logs show an error that needs explaining, a web agent searches for it and posts what the results suggest. Proposing
and applying fixes is not built yet. There is no agent framework: the agent loop is written by hand
([src/agents/loop.ts](src/agents/loop.ts)).

## Running it

You need Node 22.19 or newer, [pnpm](https://pnpm.io), [minikube](https://minikube.sigs.k8s.io) with a container
runtime for it (Docker Desktop, or Colima), a recent `kubectl` (the tools use `kubectl events`), and
[Ollama](https://ollama.com) with the `qwen3.5:9b` model, and a [Brave Search API](https://brave.com/search/api/) key
for the web agent. Setup on macOS is below.

```bash
pnpm install
ollama pull qwen3.5:9b

# a cluster with healthy pods and four broken ones (healthy.yaml first: it creates the namespace)
minikube start -p war-room
kubectl --context war-room apply -f cluster/healthy.yaml
kubectl --context war-room apply -f cluster/broken.yaml
kubectl --context war-room apply -f cluster/billing.yaml   # optional: a second namespace to scan

pnpm war-room --context war-room            # the team: live view in the browser, board printed at the end; Ctrl+C to stop
pnpm war-room --context war-room --verbose  # the same, with the model's messages
pnpm investigate --context war-room         # a single agent doing the whole job, for comparison
```

The web agent needs the key in a file called `.env` in the project root (git ignores it):

```
BRAVE_API_KEY=your-key-here
KUBE_CONTEXT=minikube
```

The script loads it, and stops with an error naming `BRAVE_API_KEY` if it is missing. `KUBE_CONTEXT` is optional: it is
the default cluster context, so you need not type `--context` on every run.

The cluster to investigate is named by `--context`, or by `KUBE_CONTEXT` in `.env` when the flag is left out. The flag
wins when both are given. With neither, the script stops with an error that says how to give one. Use the name of your own
context (`kubectl config get-contexts` lists them), for example `--context minikube`. `pnpm investigate` reads the same
default.

There is no namespace flag. The script lists the cluster's namespaces and scans every one except the system ones (those
starting with `kube-`), one after another, onto one board. A namespace that cannot be listed, for lack of permission for
example, is reported and skipped. `LLM_MODEL` and `OLLAMA_HOST` change the model and where Ollama runs. Only
`qwen3.5:9b` has been tried.

### Watching a run

`pnpm war-room` prints the address of a live view, <http://127.0.0.1:5555>.

- **Cluster panel (top left).** The kubectl context, the model, the Kubernetes version and how many nodes are ready. The
  version and nodes are read from the cluster with two read-only calls, and if one cannot be read, for lack of permission
  for example, the panel says so and shows the rest.
- **Namespaces.** "All namespaces" first, then each namespace that was scanned, with a badge: `N open`, `all done`, or
  `no issues` for one with no unhealthy pods. Choosing one shows only its pods, and the choice is kept in the address, so
  a reload shows the same one.
- **The summary.** For the chosen scope: unhealthy pods, tasks done, web lookups and restarts, and what the team is doing
  right now (scanning, which agent is working, finished). Filters (all, waiting, working, done) and a search box narrow
  the pods.
- **One card for each pod.** It shows the pod's reason, its pipeline (Triage, then logs or events, then web), a strip
  with restarts, exit code, last reason and tasks done, and a panel for each task: the cause, what the tools cannot show
  and the evidence, which is collapsed. A web **hypothesis** is drawn apart from a finding, with a dashed amber border and
  the label "unverified", so it is never taken for one. Its sources are the links of the search results.

The title, the summary and the filters stay pinned at the top while the pods scroll underneath them. On a narrow screen,
where the sidebar sits above the content, they scroll with the page instead.

The page refreshes every second, so you can watch the tasks being worked on. The script keeps serving it after the agents
finish, until you press Ctrl+C.

The view only reads the board and the run. It accepts connections from your own machine only, and shows everything as
plain text, because findings quote log lines and a log can contain anything. A source link opens in a new tab and only
`http` and `https` links are kept.

Part of a real run, as printed in the terminal:

```
checkout-d6466c98c-zn5qd  [closed by logs]
  task:        Namespace: shop, Pod: checkout-d6466c98c-zn5qd, ... reason: CrashLoopBackOff, last reason: Error, ...
  logs:        [finding] Cause: DATABASE_URL is not set
               Not visible: the pod's environment, config and secrets are not visible with the available tools.
  evidence:    reason CrashLoopBackOff, exit code 1, restart count 594, last log line "FATAL: DATABASE_URL is not set"
```

### Setting up on macOS

```bash
brew install node pnpm kubectl minikube ollama

# a container runtime for minikube: install Docker Desktop and open it once,
# or use Colima instead: brew install colima docker && colima start

git clone https://github.com/meirakrish/k8s-war-room.git
cd k8s-war-room
pnpm install

ollama serve &                 # or open the Ollama app; it listens on http://localhost:11434
ollama pull qwen3.5:9b         # several GB, and the model needs free memory to run
```

Then create the cluster as above, with `minikube start -p war-room --driver=docker`. The context that `kubectl` and
the script use is named after the profile, so pass that name as `--context <name>`. The images in `cluster/` (busybox, python, nginx)
exist for Apple silicon.

If something fails to start:

| You see                                                          | Look at                                                                |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------- |
| a connection error to `localhost:11434`                          | Ollama is not running                                                  |
| `kubectl` cannot reach the cluster, or `minikube` fails to start | Docker (or Colima) is not running; check `minikube status -p war-room` |
| `Port 5555 is already in use`                                    | an earlier `pnpm war-room` is still open: stop it with Ctrl+C          |
| every task stays `inProgress`, or replies are empty              | the model: see `docs/STATUS.md`, and try `--verbose`                   |

Project status, the decisions behind the design and the plan are in [docs/STATUS.md](docs/STATUS.md).

Tests need neither a cluster nor a model:

```bash
pnpm test
pnpm typecheck
pnpm format:check
```

## The agents

An agent has a narrow job and a small set of tools. Splitting the work keeps each one focused, and will let only one
of them ever change the cluster.

| Agent      | Job                                                   | Runs on | Status    |
| ---------- | ----------------------------------------------------- | ------- | --------- |
| Triage     | Finds unhealthy pods in each namespace, one task each | code    | built     |
| Logs       | Takes pods that have run: reads their logs            | a model | built     |
| Events     | Takes pods that never started: reads their events     | a model | built     |
| Web        | Searches the web for an error the logs quoted         | a model | built     |
| Remediator | Proposes a fix; applies it only after approval        | a model | not built |
| Reviewer   | Checks the proposed fix before the engineer sees it   | a model | not built |

**The web agent.** After Logs or Events closes a task, code decides whether the error is worth a search: the pod
crashed on its own (last reason `Error`, not OOMKilled or an image problem) and the finding quotes a log line. If so, it
puts a lookup task on the board. The Web agent takes it, searches once, and posts a **hypothesis**, never a finding: it
says what the sources suggest and what the search does not confirm. The search text is fixed by code, so the model types
no query, and the links on the post are the ones the search returned, so the model cannot copy one wrongly. Logs and Events always run first, so the lookup tasks they create are waiting.

Triage started as a model and is now plain code. Which pods are unhealthy, which have logs and what is known about them
are facts in the pod summary, and the model got them wrong: it created tasks for healthy pods and made up an exit code.
Models are used where judgment is needed, which is reading the evidence.

## The board

Agents never contact each other. They communicate only through the board, which holds **tasks** (work to do) and
**posts** (what someone learned).

For example, Triage creates a task for the `checkout` pod. The Logs agent claims it, reads the logs and submits a
finding with the log line as evidence. Whoever reads the board later sees both, without talking to either agent.

The board enforces its own rules:

- A task can be claimed once, and only by the agent it is for.
- Only the agent that claimed a task can complete it.
- A model completes its task by submitting a result with a cause, the evidence and what the tools cannot show. A task
  without a result stays in progress and is tried once more.

The board is its own program, `board-mcp`, an [MCP](https://modelcontextprotocol.io) server over stdio. The script
starts it and uses it through the same `Board` interface as the in-memory version, and the same tests run against both.
It keeps its data in memory, so each run starts empty.

## Safety

- **Read-only.** Every cluster call goes through one function that allows only `get`, `logs`, `describe` and `events`,
  runs `kubectl` without a shell, and always names the cluster context.
- **Model input is checked.** Namespaces and pod names must match Kubernetes naming rules before they reach `kubectl`.
- **The web search is fixed by code.** The text comes from the cleaned log line in the task: no pod name, namespace,
  timestamp or process id. The model never types a query.
- **Web text is untrusted.** Results are limited to three, with their snippets cut short and marked as untrusted web
  content. A web result is posted as a `hypothesis`, so nothing downstream treats it as a verified finding.
- **A model cannot choose who it is.** The agent name and the task id are fixed by code when its tools are created.

## Skills

A skill is a short runbook for one kind of failure: how to recognize it, what to check next, what confirms it, what
rules it out, and what the tools cannot show. Skills are plain files, one folder per skill (`skills/<name>/SKILL.md`),
so adding one needs no code change.

| Skill                 | Recognized by                               | Why it exists                                                                    |
| --------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| `oomkilled`           | last reason `OOMKilled`, exit code 137      | the pod shows `CrashLoopBackOff`; the real cause is only in the last termination |
| `image-pull-error`    | reason `ErrImagePull` or `ImagePullBackOff` | the registry's words say which cause it is; the model must not guess a fix       |
| `crashloop-app-error` | reason `Error`, exit code 1, restarts       | only a log line is a cause; an exit code alone is not                            |

An agent sees only each skill's name and one-line description in its system prompt. When a description matches what it
sees, it calls the `load_skill` tool and gets the full runbook. This keeps the prompt short, and the model reads a
runbook only when it needs it. The loader reads the folder once at startup and fails with the skill's name if a header
is missing, or if the name does not match the folder.

## Known limits

- The findings have the right shape, but nothing checks that they are correct. That is the Reviewer's job.
- A small local model varies between runs and does not always follow a runbook completely.
- `pod_logs` does not choose a container, so pods with several containers are not handled.
- `board-mcp` trusts the agent name its client sends, which is acceptable only for a local, single-user setup.
- The web agent sends the quoted log line to Brave Search. A log line can contain anything, including values you would
  not want to share, so do not run it against workloads whose logs are sensitive.
- The web agent searches for every application crash, including messages that explain themselves, such as
  `DATABASE_URL is not set`. Code cannot tell which ones need it.
- A hypothesis is only as good as the model's reading of three search results. For the `gateway` pod it first listed
  `chown` and `chmod` fixes, which its prompt forbids. After the prompt was tightened the fixes were gone, but it still
  missed that the pod runs as a non-root user. Search results are not filtered for age, so an old documentation page can
  be among the sources.
- Before the search text is sent, the pod name, the timestamp, the process ids, host and port pairs, cluster DNS names
  and IP addresses are removed, so `could not connect to ledger-db:5432` is sent as `could not connect to`. A bare
  service name with no port, and a two-part name like `ledger-db.billing`, are not recognised, and so are still sent. The
  rule also takes out a short image tag such as `redis:7`, and any `word:123` pair such as `status:404`.
- The live view exists only while the script runs, on port 5555, and has no login.

## Next

Remediator and Reviewer with an approval gate, persistent storage for the board (SQLite) so past incidents can be viewed, and
evaluation runs against deliberately broken clusters. The evaluation is also where the web agent's prompt
gets tuned, on more than one pod.

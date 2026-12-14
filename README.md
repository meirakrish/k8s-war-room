# k8s-war-room

A team of local AI agents that investigates the broken pods in a Kubernetes cluster, and shows what it found on a web page.
Most tools of this kind are a command line. Here you start it from the terminal and follow the investigation in the browser.

![A pod's page: its cause, the evidence and the command that would fix it](docs/images/pod-fix.png)

## The problem

When a pod breaks in Kubernetes, the engineer on call has to find out why. That means checking several places and
putting the evidence together: the pod's state, its logs, the cluster events, sometimes a web search for the error.
For example, `checkout` shows `Error` and its logs say `DATABASE_URL is not set`, while `recommender` shows
`CrashLoopBackOff` but was really `OOMKilled`, which only the last termination state reveals.

k8s-war-room does that investigation with a team of agents. It hands the engineer the likely cause and the evidence for
it. The goal is to also propose a fix, with nothing changing in the cluster unless the engineer runs it.

**Where it stands:** the investigation works, with agents that communicate through a board served over MCP. It scans
every namespace of the cluster that is not a system one. When the logs show an error that needs explaining, a web agent searches for it and posts what the results suggest. For a
pod that a Deployment owns, a remediator proposes a fix, a reviewer can block it, and the page shows the
command for a fix the reviewer passed. **Nothing in the project ever changes the cluster**: the engineer copies the command and runs it.
There is no agent framework: the agent loop is written by hand ([src/agents/loop.ts](src/agents/loop.ts)).

## Running it

You need Node 22.19 or newer, [pnpm](https://pnpm.io), [minikube](https://minikube.sigs.k8s.io) with a container
runtime for it (Docker Desktop, or Colima), a recent `kubectl` (the tools use `kubectl events`), and
[Ollama](https://ollama.com) with the `qwen3.5:9b` model, and a [Brave Search API](https://brave.com/search/api/) key
for the web agent. Setup on macOS is below.

```bash
pnpm install
ollama pull qwen3.5:9b

# a cluster with healthy and broken pods (healthy.yaml first: it creates the namespace)
minikube start -p war-room
kubectl --context war-room apply -f cluster/healthy.yaml
kubectl --context war-room apply -f cluster/broken.yaml
kubectl --context war-room apply -f cluster/billing.yaml        # optional: a second namespace to scan
kubectl --context war-room apply -f cluster/other-failures.yaml # optional: more kinds of failure
kubectl --context war-room apply -f cluster/more-failures.yaml  # optional: and more, in a namespace of their own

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

Agents work one after the other, and each runs up to 2 of its own tasks at once (`WAR_ROOM_PARALLEL` changes the number).
This is faster only if Ollama generates that many requests at once, so start it with `OLLAMA_NUM_PARALLEL=2`; otherwise the
second request waits in a queue. `node scripts/parallel-probe.ts` shows which of the two you have.

### Watching a run

`pnpm war-room` **opens the page in your browser** when it starts, and prints the same link, <http://127.0.0.1:5555>. To not
open a browser, pass `--no-open` or set `WAR_ROOM_OPEN=0`. See [The page](#the-page).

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

## The page

It refreshes every second, so you can watch the agents work, and it stays up after they finish, until you press Ctrl+C.

- **Problems.** Every unhealthy pod on the left, under its namespace. For the chosen one: its Deployment, image, CPU and
  memory, uptime and restarts; what it needs now (**Run the command**, **Fix by hand**, or still in progress) with the cause
  and the evidence; then how the team got there, one step for each agent. A web **hypothesis** is drawn apart from a
  finding, marked "unverified: from a web search". A task an agent gave up on shows as "no result".
- **Skills, Tools, Agents.** The runbooks, what the agents can call, and who they are.
- **Info.** The context, the model, the cluster's version and nodes, and what was checked.
- **Stop.** While the team works, this starts no new task and lets the running ones finish. What was found stays on the
  page.
- **Rescan.** Once the team has finished, this checks the cluster again without restarting, as a new run with its own file
  in `runs/`.

A cause that no command can fix is left to you, with the evidence for it:

![A pod that has to be fixed by hand: a volume that cannot be mounted](docs/images/pod-manual.png)

The runbooks the agents follow can be read on the page:

![The Skills page, with a runbook open](docs/images/skills.png)

The page accepts connections from your own machine only, and shows everything as plain text, because findings quote log
lines and a log can contain anything. A source link opens in a new tab, and only `http` and `https` links are kept.

## The agents

An agent has a narrow job and a small set of tools. Splitting the work keeps each one focused, and none of them can
change the cluster: the Remediator only proposes.

| Agent      | Job                                                   | Runs on | Status |
| ---------- | ----------------------------------------------------- | ------- | ------ |
| Triage     | Finds unhealthy pods in each namespace, one task each | code    | built  |
| Logs       | Takes pods that have run: reads their logs            | a model | built  |
| Events     | Takes pods that never started: reads their events     | a model | built  |
| Services   | Takes Services no pod is behind: compares the labels  | a model | built  |
| Web        | Searches the web for an error the logs quoted         | a model | built  |
| Remediator | Proposes a fix for a pod a Deployment owns            | a model | built  |
| Reviewer   | Reads each proposal against the Deployment; can block | a model | built  |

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
Each run is saved in its own SQLite file in `runs/`, named by the time it started (`--no-save` or `WAR_ROOM_SAVE=0` keeps it
in memory instead). The run's header information is stored in the same file. `pnpm war-room --list-runs` lists the saved runs and
`pnpm war-room --replay runs/<file>.db` shows one again on the same page, read-only: it needs no cluster and no model.

## Proposals

When Logs or Events, and the web agent if there was a lookup, are done with a pod, code puts one task for the
**Remediator** on the board. The pod must be owned by a Deployment (a DaemonSet, a StatefulSet or a bare pod gets none),
its cause must be known, and **a command must be able to fix it**: the pod's facts must say it was killed for memory
(`OOMKilled`, or exit code 137) or cannot start because of its image (`ImagePullBackOff`, `ErrImagePull`,
`InvalidImageName`). Any other cause is an application error, such as a missing setting or a database that cannot be
reached, and no command fixes that. Those pods get no proposal, and no model run is spent on them. The Remediator reads the Deployment with `get_workload`, which shows each container's name,
image and memory limit and never an environment variable, and delivers a proposal with `propose_fix`.

A proposal is data: a summary, the reason, the risk, and one change from a short list.

| Change             | Meant for                                   | Becomes                                           |
| ------------------ | ------------------------------------------- | ------------------------------------------------- |
| `set_memory_limit` | a container killed for exceeding its memory | `kubectl ... set resources ... --limits=memory=X` |
| `set_image`        | an image or a tag that does not exist       | `kubectl ... set image ... container=image`       |
| `manual`           | anything that needs a value or a decision   | no command: a person has to decide                |

The model fills in flat fields (`action`, `container`, `memory`, `image`), and **code builds the command** from them, after
checking each field against a strict pattern. A model never types a command.

For every proposal that has a command, code puts a task for the **Reviewer** on the board. It reads the proposal, the cause
and the evidence, checks them against the Deployment with `get_workload`, and says `ok` or `block`, with reasons. A block
is not advice: a blocked proposal gets no command. A manual proposal is not reviewed, since there is nothing
to run. Without a verdict, there is no command either.

The page shows the command for a proposal the reviewer passed. The project does not run it.

## Safety

- **Nothing here changes the cluster.** The `kubectl` function stays read-only. A fix is a proposal, and the page shows
  a command for a person to run.
- **A model never types a command.** It fills in fields, each checked against a strict pattern (a namespace, a Deployment
  name, a container name, a memory quantity, an image reference), and code builds the command. The context in it is
  quoted for a shell if it needs it. A field that does not belong to the chosen change is refused, not ignored.
- **A proposal is aimed by its task, not by the model.** The namespace and the Deployment come from the task, fixed by code
  when the tool is made.
- **The page cannot change the cluster.** The server listens on this machine only. Its one request that does anything is
  Rescan, which reads the cluster again, and it needs a header another web page cannot send and the server's own host name.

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

| Skill                    | For a pod that                                             |
| ------------------------ | ---------------------------------------------------------- |
| `crashloop-app-error`    | keeps exiting with an error                                |
| `oomkilled`              | is killed for using too much memory                        |
| `permission-denied`      | crashes because it may not write, open or listen           |
| `probe-failure`          | is stopped from outside again and again                    |
| `not-ready`              | is running and never becomes ready                         |
| `image-pull-error`       | cannot pull its image                                      |
| `missing-config`         | refers to a ConfigMap, a Secret or a key that is not there |
| `unschedulable`          | fits on no node                                            |
| `bad-command`            | names a program that cannot be started                     |
| `volume-mount`           | waits for a volume that cannot be mounted                  |
| `dependency-unreachable` | cannot connect to something it needs                       |
| `service-no-endpoints`   | is a Service that no pod is behind                         |

An agent sees only each skill's name and one-line description in its system prompt. When a description matches what it
sees, it calls the `load_skill` tool and gets the full runbook. This keeps the prompt short, and the model reads a
runbook only when it needs it. The loader reads the folder once at startup and fails with the skill's name if a header
is missing, or if the name does not match the folder.

## Known limits

- The findings have the right shape, but nothing checks that they are correct. The Reviewer checks a proposal against the
  Deployment, not a finding against the cluster.
- Proposals are for pods a Deployment owns, and only a memory limit and an image can become a command, so only a memory
  kill or an image problem gets one. Every other cause is left to the engineer, with no proposal. In a real run the Remediator proposed an image the Deployment already used; the Reviewer blocked it. A 9B model
  reviewing a 9B model is a safeguard, not a guarantee, and the command is still yours to read before you run it.
- A proposal the reviewer gave no verdict for, or blocked, gets no command, so the engineer would have to work it out by
  hand.
- A small local model varies between runs and does not always follow a runbook completely.
- `pod_logs` reads every regular container of a pod, each under its own label and cut to its own size, init containers first.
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
- The page exists only while the script runs, on port 5555, and has no login.

## Next

Evaluation runs (`pnpm eval`, see docs/STATUS.md) for the newer skills.

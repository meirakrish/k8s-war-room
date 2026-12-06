---
name: probe-failure
description: Use when a container starts normally and is then stopped from outside again and again, shown as a rising restart count with a last reason of Completed (exit code 0) or an exit code of 137 that is not OOMKilled, and logs that end in a clean shutdown with no application error.
---

# Probe failure

The application starts and runs, and something outside it stops it. The usual reason is a liveness probe that fails: the kubelet asks the container a question, gets no answer, and restarts it.

## How to recognize it

In the pod summary, look at the container:

- `restartCount` is above 0 and rising, and the state is `waiting` with `CrashLoopBackOff`.
- `lastReason` is `Completed` with `lastExitCode` 0, or the exit code is 137 and the reason is not `OOMKilled`.
- The previous log shows a normal start and then a shutdown: lines about a signal, `exit`, `shutting down` or `gracefully`, and no error before them.

A process that handles the stop signal exits with 0. One that ignores it is killed after a grace period and shows 137. Both come from the same cause.

## What to check next

1. Read the logs of the previous run: call the logs tool with `previous: true`. Check that the application started and that nothing in the log is an error. If there is an error, this is not a probe failure: use the crash skill.
2. Note the last lines. They show the shutdown, and sometimes the request the probe sent.

## What confirms it

Probe failures are recorded as `Unhealthy` events (`Liveness probe failed: ...`) followed by a `Killing` event. If you can read the events, quote them, and the cause is confirmed. If you cannot, the pattern above is only a strong sign.

## What rules it out, or points elsewhere

- `lastReason: OOMKilled` is a memory kill: use the memory skill.
- `lastReason: Error` with an exit code such as 1 or 2 is an application crash: the log holds the cause.
- Exit code 137 with no clean shutdown in the log and no OOM could be the node or a manual kill. Say that it is not determined.

## What you cannot see

You cannot read the pod's spec, so you do not see the probe, its path, its port or its timing, and you may not be able to read the events. Say so. Do not guess the path or the port, and do not say the probe is the cause as a fact when the events were not read.

## How to report it

Write the entry for this pod with these four lines, and fill in the values from the tools. The first line is the exact pod name from `list_pods`:

```
Pod: <pod name>
Cause: the container starts normally and is then stopped from outside: its log ends in a clean shutdown with no application error. A failing liveness probe is the usual reason, and it is not confirmed.
Evidence: last reason <reason>, exit code <code>, restart count <number>, last log line "<line>".
Not visible: the probe configuration and the events (Unhealthy, Killing) are not visible with the available tools.
```

- Always write all four lines. If you did read the events, quote the `Unhealthy` message in the Evidence line and drop "and it is not confirmed" from the Cause line.
- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. The `Pod` line is not needed, because the task names the pod. Each field is under 500 characters.
- If the log is empty, or the tool could not read it, that text is not a log line: write `logs empty` or `logs could not be read ("<the tool's error>")` in the Evidence line.
- Do not recommend a new probe, a path or a timeout.

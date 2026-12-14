---
name: not-ready
description: Use when a container is running and not ready, with a restart count of 0 and no termination reason, so it has not crashed and has not been restarted.
---

# Running but not ready

The application is running, and Kubernetes does not send it traffic because it is not ready. The usual reason is a readiness probe that fails.

## How to recognize it

In the pod summary, the container's state is `running`, it is not ready, and `restartCount` is 0.

## What to check next

Read the current log (`previous: false`: there is no previous run). Look for requests from `kube-probe` that get an error status such as 404 or 500, or for lines saying the application is still starting or waiting for something.

## What confirms it

A log line that shows the failing check or what the application is waiting for. An `Unhealthy` event (`Readiness probe failed: ...`) confirms the probe, if you can read the events.

## What rules it out, or points elsewhere

A restart count above 0 means the container has been stopped: use the probe or crash skill.

## What you cannot see

You cannot read the pod's spec, so you do not see the probe, its path or its port. Do not guess them.

## How to report it

```
Cause: the container is running but not ready: <what the log shows, in plain words>.
Evidence: state running, restart count 0, last relevant log line "<line>".
Not visible: the readiness probe's configuration is not visible with the available tools.
```

- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. Each field is under 500 characters.
- If the log shows no reason, write `Cause: the container is running but not ready; the log does not show why.`
- Do not recommend a fix.

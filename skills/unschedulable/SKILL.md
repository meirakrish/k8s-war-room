---
name: unschedulable
description: Use when a pod never started because the cluster could not place it on a node, shown as phase Pending with no container status yet and a FailedScheduling event.
---

# Unschedulable

The pod was created, but no node can run it, so no container was ever made.

## How to recognize it

In the task and the pod summary:

- `phase: Pending`, and the task says `no container status yet`: there are no containers to read.
- There is no `reason` or `message` on a container, because none exists.

The cause is in the events, not in the pod summary.

## What to check next

1. Read the pod's events (`get_events` for the pod). Look for a `FailedScheduling` event. Its message counts the nodes and says why each was ruled out, for example `0/1 nodes are available: 1 Insufficient memory`.
2. Do not read the logs. There is no container, so there are none.

## What confirms it

A `FailedScheduling` event on the pod. Read its words, because they say which of these it is:

| The message says                                                                  | The cause is                                            |
| --------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `Insufficient memory`, `Insufficient cpu`                                         | the pod asks for more than any node has left            |
| `had untolerated taint`                                                           | every node is tainted, and the pod does not tolerate it |
| `didn't match Pod's node selector`, `node affinity`                               | no node has the labels the pod insists on               |
| `unbound immediate PersistentVolumeClaims`, `persistentvolumeclaim ... not found` | the volume it needs does not exist or is not bound      |
| `Too many pods`                                                                   | every node is at its limit of pods                      |

A message can list several reasons for different nodes. Report each one.

## What rules it out, or points elsewhere

- A container summary with a reason such as `ErrImagePull` or `CreateContainerConfigError` means the pod was placed on a node: use the image or the config skill.
- A restart count above 0 means the pod ran: this is not a scheduling problem.
- Events `Scheduled` and `Pulled` mean the scheduler did its part.

## What you cannot see

The tools do not show the pod's resource requests, the nodes' capacity or their taints and labels. The event says what did not fit, not by how much. Say so. Do not invent a number, and do not say which request is too large unless the event names it.

## How to report it

Write the entry for this pod with these four lines, and fill in the values from the tools. The first line is the exact pod name from `list_pods`:

```
Pod: <pod name>
Cause: the pod cannot be scheduled: <what the event says, in plain words>.
Evidence: event FailedScheduling, message "<the message>".
Not visible: the pod's resource requests and the nodes' capacity, taints and labels are not visible with the available tools.
```

- Always write all four lines.
- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. The `Pod` line is not needed, because the task names the pod. Each field is under 500 characters.
- Quote the event message exactly.
- Do not recommend lowering a request or adding a node.

---
name: volume-mount
description: Use when a pod stays in ContainerCreating, shown as phase Pending with a waiting reason of ContainerCreating and a restart count of 0, usually with a FailedMount event.
---

# A volume cannot be mounted

The pod was placed on a node, and a volume it needs cannot be set up, so the container is never created.

## How to recognize it

The container's state is `waiting` with reason `ContainerCreating` for more than a moment, and `restartCount` is 0.

## What to check next

Read the pod's events (`get_events`). Look for `FailedMount` or `FailedAttachVolume`, and read the message: it names the volume and what is missing.

## What confirms it

A `FailedMount` or `FailedAttachVolume` event.

## What rules it out, or points elsewhere

With no such event, the pod may simply still be starting, for example pulling a large image. Say that the cause is not determined.

## What you cannot see

You cannot read the pod's spec, ConfigMaps, Secrets or volume claims.

## How to report it

```
Cause: the container cannot be created: volume <name> cannot be mounted because <what the message says>.
Evidence: reason ContainerCreating, event "<the message>".
Not visible: the ConfigMaps, Secrets and volume claims themselves are not visible with the available tools.
```

- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. Each field is under 500 characters.
- Do not propose a fix.

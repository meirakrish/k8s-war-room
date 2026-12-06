---
name: missing-config
description: Use when a container cannot be created because something it refers to is missing, shown as a waiting reason of CreateContainerConfigError, usually on a Pending pod with a restart count of 0 and a message about a ConfigMap or a Secret.
---

# Missing config

The container never started, because the pod refers to a ConfigMap, a Secret or a key that the cluster cannot find.

## How to recognize it

In the pod summary, look at the container:

- `state: "waiting"` and `reason` is `CreateContainerConfigError`.
- `restartCount` is 0, and the pod `phase` is `Pending`.
- `message` names what is missing, for example `couldn't find key bucket in ConfigMap shop/reports-config` or `secret "db-password" not found`.

## What to check next

1. Read the pod's events (`get_events` for the pod). Look for a `Failed` event with the same message. It repeats while the kubelet keeps trying.
2. Do not read the logs. The container never ran, so there are none.

## What confirms it

The reason `CreateContainerConfigError` together with a message that names the missing object. Read the words, because they say which of these it is:

| The message says                                  | What is missing                                   |
| ------------------------------------------------- | ------------------------------------------------- |
| `couldn't find key K in ConfigMap N/C`            | the ConfigMap C exists, but has no key K          |
| `couldn't find key K in Secret N/S`               | the Secret S exists, but has no key K             |
| `configmap "C" not found`, `secret "S" not found` | the ConfigMap or the Secret itself does not exist |

## What rules it out, or points elsewhere

- Reason `ErrImagePull` or `ImagePullBackOff` is an image problem: use the image skill.
- A restart count above 0 means the container did start. If it then exits, it is a crash: use the crash skills.
- An event `FailedScheduling` means the pod was never placed on a node: this is not a config problem.

## What you cannot see

The tools do not show ConfigMaps or Secrets, so you cannot say what is in them, which keys they have or whether the object exists under another name. Say so. Never write a value from a Secret, and do not guess the key that was meant.

## How to report it

Write the entry for this pod with these four lines, and fill in the values from the tools. The first line is the exact pod name from `list_pods`:

```
Pod: <pod name>
Cause: the container cannot be created: <what the message says is missing, in plain words>.
Evidence: reason CreateContainerConfigError, message "<the message>".
Not visible: the ConfigMaps and Secrets themselves, their keys and values, are not visible with the available tools.
```

- Always write all four lines.
- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. The `Pod` line is not needed, because the task names the pod. Each field is under 500 characters.
- Quote the message from the pod summary or the events, and say which of the two it came from.
- Do not propose a key, a value or a fix.

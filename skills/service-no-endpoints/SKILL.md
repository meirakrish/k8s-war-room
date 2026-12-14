---
name: service-no-endpoints
description: Use when the task names a Service whose selector matches no pod, so it has no endpoints and whatever calls it gets no answer.
---

# A Service with no pods behind it

A Service sends traffic to the pods that carry every label in its selector. When no pod does, the pods can all be healthy and the application is still down.

## What to check next

Call `get_service` with the namespace and the Service's name. It gives the selector and the labels of each pod in the namespace.

## What confirms it

No pod has every label of the selector. Compare them key by key and value by value. A pod whose labels differ from the selector only by a letter, a dash or a suffix is the likely intended one.

## What rules it out

A pod that does carry all the labels: then the selector is not the problem. Say that the cause is not determined.

## What you cannot see

You cannot tell whether the selector or the pods' labels are wrong, or whether the pods were meant to exist at all, for example a Deployment scaled to zero. Say so.

## How to report it

```
Cause: no pod has the labels the Service selects (<selector>)<; the closest is <pod> with <its labels>>.
Evidence: selector <selector>, pod labels <the closest pods and their labels>.
Not visible: whether the selector or the labels are the mistake is not visible with the available tools.
```

- Leave out the part about the closest pod if none is close.
- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. Each field is under 500 characters.
- Do not recommend a fix.

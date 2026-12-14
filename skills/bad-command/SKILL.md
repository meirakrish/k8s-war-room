---
name: bad-command
description: Use when a container's program could not be started at all, shown as a reason of RunContainerError or StartError, or a message such as "executable file not found".
---

# The command cannot be started

The runtime could not start the container's program, so the application never ran and wrote no log. The usual reason is a command or argument that names a file the image does not have, or one that may not be executed.

## How to recognize it

The pod summary shows `reason` `RunContainerError`, or a last termination reason `StartError` with exit code 128 or 127.

## What to check next

Read the pod's events (`get_events`). A `Failed` event holds the runtime's error. Do not look for logs: there are none.

## What confirms it

A message that names what could not be run, for example `exec: "send-mail": executable file not found in $PATH`.

## What you cannot see

You cannot read the pod's spec or look inside the image, so you do not know which program was meant.

## How to report it

```
Cause: the container cannot start: <what could not be run, and why, from the message>.
Evidence: reason <reason>, message "<the important part of the message>".
Not visible: the pod's command and the files in the image are not visible with the available tools.
```

- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. Each field is under 500 characters.
- Do not propose another command or a fix.

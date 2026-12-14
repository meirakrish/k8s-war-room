---
name: permission-denied
description: Use when the log of a crashing container says "Permission denied" or EACCES for a file, a directory or a port, for example "mkdir() ... failed (13: Permission denied)". Choose it over the crash skill.
---

# Permission denied

The application tried to create, write or open something that its user is not allowed to. The usual reason is that the container runs as a non-root user while the image was built to run as root.

## How to recognize it

The log of the previous run holds `Permission denied`, often with `(13: ...)` or `EACCES`, and names a path or a port. A line saying a `user` directive is ignored without super-user privileges confirms the process is not root.

## What rules it out

A server, database or Kubernetes API that answers `Permission denied` or `Forbidden` is about credentials, not files: use the crash skill. `Read-only file system` is a different error: use the crash skill.

## What you cannot see

You cannot read the pod's security settings, the user the image expects, or the file permissions. Do not name a user id.

## How to report it

```
Cause: <program> has no permission for <path or port>; it likely runs as a non-root user with an image built to run as root.
Evidence: reason <reason>, exit code <number>, restart count <number>, last log line "<line>".
Not visible: the pod's security settings, the image's expected user and the file permissions are not visible with the available tools.
```

- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. Each field is under 500 characters.
- Do not recommend a fix.

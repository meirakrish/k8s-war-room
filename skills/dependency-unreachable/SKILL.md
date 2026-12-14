---
name: dependency-unreachable
description: Use when the log of a crashing container says it could not reach another service, for example "connection refused", "ECONNREFUSED", "timed out", "no such host" or "ENOTFOUND". Choose it over the crash skill.
---

# A dependency cannot be reached

The application needs another service, such as a database or a queue, could not connect to it, and exited.

## How to recognize it

The log of the previous run says a connection failed, and usually names the address: `could not connect to <host>:<port>: connection refused`, `ECONNREFUSED`, `i/o timeout`, `no such host`, `ENOTFOUND`.

## What rules it out, or points elsewhere

If the other service answered and rejected the login or the request (`authentication failed`, `Forbidden`, `Permission denied`), it was reached: use the crash skill. A probe or a clean shutdown with no connection error is not this either.

## What you cannot see

You cannot tell whether the other service exists, is running or has endpoints, or whether a network policy blocks the way. Do not say why it cannot be reached.

## How to report it

```
Cause: the application could not reach <address from the log>: <the error in the log's words>.
Evidence: reason <reason>, exit code <number>, restart count <number>, last log line "<line>".
Not visible: whether that service exists or runs, and the network between them, are not visible with the available tools.
```

- If you have the `submit_finding` tool, put the text after `Cause:` in `cause`, the text after `Evidence:` in `evidence` and the text after `Not visible:` in `notVisible`. Each field is under 500 characters.
- Do not recommend a fix.

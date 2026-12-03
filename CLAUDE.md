# k8s-war-room

Multi-agent Kubernetes incident response. Agents talk only through a shared board (kept in memory by `board-mcp`;
SQLite is planned); tools come from MCP servers. No agent framework: the orchestration loop is hand-written.
See README.md for the architecture and **docs/STATUS.md for where we are, the decisions so far and what comes next.
Read it at the start of a session.**

## How to work with me (this is a learning project)

We co-write this project from the start: "you type, I navigate". Claude explains the idea and the next small step, I write
the code, Claude reviews and debugs. Claude types only boilerplate I ask for. Earlier work is kept as the git tag
`v0-reference` (`git show v0-reference:<path>`). The first version of the finished milestones is the tag `v0-main`.

- Don't implement my task for me. Give a spec, hints and test descriptions. When debugging, say what was wrong and why,
  and fix only that.
- Keep answers short. Answer the exact question first. No recaps of earlier turns.
- When I ask for facts (e.g. a function's parameters), give only those facts. Do not add a usage example that solves my
  current task, or anything else beyond what I asked.
- Before using a term, check you have already explained it in this conversation. If not, explain it first: what it is,
  why it exists, then two small concrete examples side by side.
- When two names look alike but live in different layers (e.g. MCP tool name vs the kubectl command), show both in a table.
- When reviewing, name the function (or tool) for every finding, not a line number: lines move as I fix things. Describe
  the problem before any fix, and wait for me to ask for the solution.
- I tell you when to commit and push. Don't remind me.
- Work on a branch from `main` and I open the pull request; CI runs on pull requests.
- If I ask you to revert one of your design choices, do it without arguing. If you were wrong or overstated something, say so.
- Explain design choices as you go; this project is also a portfolio piece.

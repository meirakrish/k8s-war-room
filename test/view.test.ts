import { describe, expect, it } from "vitest";
import type { Post, Task } from "../src/board/types.ts";
import { formatBoard } from "../src/board/view.ts";

const task: Task = {
  id: "t-1",
  status: "closed",
  description: "checkout-d6466c98c-zn5qd in namespace shop is unhealthy",
  author: "triage",
  forAgent: "logs",
  claimedBy: "logs",
};
const finding: Post = {
  taskId: "t-1",
  author: "logs",
  type: "finding",
  text: "Cause: no database URL\nNot visible: the environment",
  evidence: "FATAL: DATABASE_URL is not set",
};
const note: Post = {
  author: "triage",
  type: "finding",
  text: "payments-5d966647dc-hp8zq cannot pull its image",
  evidence: "ImagePullBackOff",
};

describe("formatBoard", () => {
  it("shows a task under its pod name, with status, result and evidence", () => {
    const view = formatBoard([task], [finding]);

    expect(view.split("\n")[0]).toBe("checkout-d6466c98c-zn5qd  [closed by logs]");
    expect(view).toContain("Cause: no database URL");
    expect(view).toContain("Not visible: the environment");
    expect(view).toContain("FATAL: DATABASE_URL is not set");
  });

  it("says when a task has no result yet", () => {
    const view = formatBoard([{ ...task, status: "open", claimedBy: undefined } as unknown as Task], []);

    expect(view).toContain("[open, for logs]");
    expect(view).toContain("none yet");
  });

  it("shows a post without a task under its own pod name, and only once", () => {
    const view = formatBoard([task], [finding, note]);

    expect(view).toContain("payments-5d966647dc-hp8zq  [no task]");
    expect(view.match(/cannot pull its image/g)).toHaveLength(1);
    expect(view.match(/no database URL/g)).toHaveLength(1);
  });

  it("falls back to a generic heading when no pod name is found", () => {
    expect(formatBoard([{ ...task, description: "look around" }], [])).toContain("task t-1");
    expect(formatBoard([], [{ ...note, text: "all quiet", evidence: "list_pods" }])).toContain("general  [no task]");
  });

  it("says when the board is empty", () => {
    expect(formatBoard([], [])).toBe("The board is empty.");
  });
});

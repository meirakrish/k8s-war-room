import { describe, expect, it } from "vitest";
import { parseParallel, runWithLimit } from "../src/agents/parallel.ts";

/** Work that stays unfinished until the test finishes it. */
const controlled = () => {
  const started: number[] = [];
  const finish: (() => void)[] = [];
  const work = (item: number) => {
    started.push(item);
    return new Promise<void>((done) => (finish[item] = done));
  };
  return { started, finish, work };
};
const tick = () => new Promise((done) => setImmediate(done));

describe("runWithLimit", () => {
  it("runs at most `limit` at once, and starts the next as soon as one ends", async () => {
    const { started, finish, work } = controlled();
    let ended = false;
    const all = runWithLimit([0, 1, 2], 2, work).then(() => (ended = true));

    expect(started).toEqual([0, 1]);
    finish[1]!();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    finish[0]!();
    await tick();
    expect(ended).toBe(false);
    finish[2]!();
    await all;
  });

  it("runs one after the other with a limit of 1", () => {
    const { started, work } = controlled();
    void runWithLimit([0, 1], 1, work);
    expect(started).toEqual([0]);
  });

  it("ends at once with no items", async () => {
    await runWithLimit([], 2, async () => {
      throw new Error("not called");
    });
  });

  it("rejects when a call rejects", async () => {
    await expect(runWithLimit([1], 2, () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });
});

describe("parseParallel", () => {
  it("is 2 unless WAR_ROOM_PARALLEL says otherwise", () => {
    expect(parseParallel({})).toBe(2);
    expect(parseParallel({ WAR_ROOM_PARALLEL: "1" })).toBe(1);
  });

  it.each(["0", "-1", "1.5", "two"])("refuses %s", (value) => {
    expect(() => parseParallel({ WAR_ROOM_PARALLEL: value })).toThrow("WAR_ROOM_PARALLEL");
  });
});

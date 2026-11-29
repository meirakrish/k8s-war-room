import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { summarizePods } from "../src/k8s/pods.ts";

// Real output captured from the cluster: test/fixtures/pods-shop.json (frontend x2, checkout, payments, recommender)
const podList = JSON.parse(readFileSync(new URL("./fixtures/pods-shop.json", import.meta.url), "utf8"));

describe("summarizePods", () => {
  it("healthy pod (frontend): phase Running, ready 1/1, container running", () => {
    const summaries = summarizePods(podList);
    const frontend = summaries.find((p) => p.name.startsWith("frontend-"));

    expect(frontend).toMatchObject({
      phase: "Running",
      readyCount: 1,
      totalCount: 1,
      containers: [{ name: "nginx", state: "running", restartCount: 0 }],
    });
  });

  it("crashed pod (checkout): container terminated with exitCode 1, restarts > 0", () => {
    const checkout = summarizePods(podList).find((p) => p.name.startsWith("checkout-"));

    expect(checkout).toMatchObject({
      readyCount: 0,
      totalCount: 1,
      containers: [{ name: "app", state: "terminated", exitCode: 1, reason: "Error" }],
    });
    expect(checkout?.containers?.[0]?.restartCount).toBeGreaterThan(0);
  });

  it("image pull error (payments): waiting, reason ImagePullBackOff, message included", () => {
    const payments = summarizePods(podList).find((p) => p.name.startsWith("payments-"));

    expect(payments).toMatchObject({
      phase: "Pending",
      containers: [{ state: "waiting", reason: "ImagePullBackOff", restartCount: 0 }],
    });
    expect(payments?.containers?.[0]?.message).toContain("nginx:1.27-alpne");
  });

  it("the trap (recommender): state is CrashLoopBackOff but lastReason is OOMKilled, lastExitCode 137", () => {
    const recommender = summarizePods(podList).find((p) => p.name.startsWith("recommender-"));

    expect(recommender?.containers?.[0]).toMatchObject({
      state: "waiting",
      reason: "CrashLoopBackOff",
      lastReason: "OOMKilled",
      lastExitCode: 137,
    });
  });

  it("a pod with no container statuses yet (Pending) does not crash the summary", () => {
    const pending = { metadata: { name: "new-pod" }, status: { phase: "Pending" } };

    const [summary] = summarizePods({ items: [pending] });

    expect(summary).toMatchObject({ name: "new-pod", phase: "Pending", readyCount: 0, totalCount: 0 });
  });

  it("the summary is much smaller than the raw JSON", () => {
    const raw = JSON.stringify(podList).length;
    const summary = JSON.stringify(summarizePods(podList)).length;

    expect(summary).toBeLessThan(raw * 0.2); // today: about 1,400 characters from about 18,800
  });
});

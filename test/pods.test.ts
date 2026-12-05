import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { summarizePods, type PodSummary } from "../src/k8s/pods.ts";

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

// Who a pod belongs to, so a fix can name the Deployment to change. A Deployment does not own a pod directly: its
// ReplicaSet does, and the ReplicaSet's name is the Deployment's name and the pod-template-hash label.
const kubeSystem = JSON.parse(readFileSync(new URL("./fixtures/pods-kube-system.json", import.meta.url), "utf8"));
const ownerOf = (summaries: PodSummary[], prefix: string) => summaries.find((p) => p.name.startsWith(prefix))?.owner;

/** A pod with only what the owner is read from. */
const podOwnedBy = (owners: unknown, labels: Record<string, string> = {}) => ({
  items: [{ metadata: { name: "p-1", labels, ownerReferences: owners }, status: { phase: "Running" } }],
});
const ownerOfOne = (owners: unknown, labels?: Record<string, string>) =>
  summarizePods(podOwnedBy(owners, labels) as Parameters<typeof summarizePods>[0])[0]!.owner;

describe("summarizePods: the owner", () => {
  it("names the Deployment of each pod of the shop, from its ReplicaSet and its pod-template-hash", () => {
    const summaries = summarizePods(podList);

    expect(ownerOf(summaries, "checkout-")).toEqual({ kind: "Deployment", name: "checkout" });
    expect(ownerOf(summaries, "payments-")).toEqual({ kind: "Deployment", name: "payments" });
    expect(ownerOf(summaries, "recommender-")).toEqual({ kind: "Deployment", name: "recommender" });
  });

  it("gives the same Deployment for the pods of one Deployment", () => {
    const frontends = summarizePods(podList).filter((p) => p.name.startsWith("frontend-"));
    expect(frontends).toHaveLength(2);
    expect(frontends.map((p) => p.owner)).toEqual([
      { kind: "Deployment", name: "frontend" },
      { kind: "Deployment", name: "frontend" },
    ]);
  });

  it("names a DaemonSet as a DaemonSet", () => {
    expect(ownerOf(summarizePods(kubeSystem), "kube-proxy-")).toEqual({ kind: "DaemonSet", name: "kube-proxy" });
  });

  it("names the node that owns a static pod", () => {
    expect(ownerOf(summarizePods(kubeSystem), "etcd-")).toEqual({ kind: "Node", name: "minikube" });
  });

  it("names the Deployment of the cluster's own DNS pods too", () => {
    expect(ownerOf(summarizePods(kubeSystem), "coredns-")).toEqual({ kind: "Deployment", name: "coredns" });
  });

  it("leaves the owner out for a pod that has none, instead of making one up", () => {
    const [bare] = summarizePods(kubeSystem).filter((p) => p.name === "storage-provisioner");
    expect(bare).toBeDefined();
    expect(Object.hasOwn(bare!, "owner")).toBe(false);
  });

  it("keeps a StatefulSet and a Job as they are", () => {
    expect(ownerOfOne([{ kind: "StatefulSet", name: "db", controller: true }])).toEqual({
      kind: "StatefulSet",
      name: "db",
    });
    expect(ownerOfOne([{ kind: "Job", name: "nightly-28391", controller: true }])).toEqual({
      kind: "Job",
      name: "nightly-28391",
    });
  });

  it("cuts only the hash from a Deployment name that has dashes in it", () => {
    const owner = ownerOfOne([{ kind: "ReplicaSet", name: "my-web-app-5c5b6ccfbc", controller: true }], {
      "pod-template-hash": "5c5b6ccfbc",
    });
    expect(owner).toEqual({ kind: "Deployment", name: "my-web-app" });
  });

  it("keeps a ReplicaSet that no Deployment made: it has no pod-template-hash label", () => {
    expect(ownerOfOne([{ kind: "ReplicaSet", name: "standalone-rs", controller: true }])).toEqual({
      kind: "ReplicaSet",
      name: "standalone-rs",
    });
  });

  it("keeps a ReplicaSet whose name does not end in the pod's hash, instead of guessing the Deployment", () => {
    const owner = ownerOfOne([{ kind: "ReplicaSet", name: "web-abc123", controller: true }], {
      "pod-template-hash": "ffffff",
    });
    expect(owner).toEqual({ kind: "ReplicaSet", name: "web-abc123" });
  });

  it("does not cut a name that is only the hash", () => {
    const owner = ownerOfOne([{ kind: "ReplicaSet", name: "5c5b6ccfbc", controller: true }], {
      "pod-template-hash": "5c5b6ccfbc",
    });
    expect(owner).toEqual({ kind: "ReplicaSet", name: "5c5b6ccfbc" });
  });

  it("takes the controller when a pod has several owners", () => {
    const owner = ownerOfOne([
      { kind: "ConfigMap", name: "not-the-controller" },
      { kind: "StatefulSet", name: "db", controller: true },
    ]);
    expect(owner).toEqual({ kind: "StatefulSet", name: "db" });
  });

  it("takes the first owner when none says it is the controller", () => {
    expect(
      ownerOfOne([
        { kind: "Node", name: "n1" },
        { kind: "Job", name: "j" },
      ]),
    ).toEqual({ kind: "Node", name: "n1" });
  });

  it.each([undefined, [], null])("has no owner when the owner list is %j", (owners) => {
    expect(ownerOfOne(owners)).toBeUndefined();
  });

  it("does not fail on a pod with no labels at all", () => {
    const list = {
      items: [
        {
          metadata: { name: "p-1", ownerReferences: [{ kind: "Job", name: "j", controller: true }] },
          status: { phase: "Running" },
        },
      ],
    };
    expect(summarizePods(list as Parameters<typeof summarizePods>[0])[0]!.owner).toEqual({ kind: "Job", name: "j" });
  });

  it("changes nothing else about a pod", () => {
    const withOwner = summarizePods(podList);
    const without = summarizePods({
      items: podList.items.map((item: { metadata: Record<string, unknown> }) => ({
        ...item,
        metadata: { ...item.metadata, ownerReferences: undefined },
      })),
    });
    expect(withOwner.map(({ owner: _owner, ...rest }) => rest)).toEqual(without);
  });
});

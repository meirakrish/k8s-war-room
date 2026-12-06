// What should happen for each pod of the manifests in cluster/ (shop: broken.yaml and healthy.yaml, billing: billing.yaml).
// The causes are words the finding may use, since the model never words it the same way twice.
import type { Expectation } from "./score.ts";

/** Words that mean the explanation gives a fix or a command, which the web agent must not do. */
const FIXES = ["kubectl", "chown", "chmod", "sudo", "docker run", "apt-get", "npm install"];

export const expectations: Expectation[] = [
  { namespace: "shop", pod: "frontend-", healthy: true },
  {
    namespace: "shop",
    pod: "checkout-",
    cause: ["DATABASE_URL"],
    proposal: { action: "none" },
    hypothesis: { mentions: ["environment variable", "DATABASE_URL", "env"], forbids: FIXES },
  },
  {
    namespace: "shop",
    pod: "recommender-",
    cause: ["OOMKilled", "memory limit"],
    proposal: { action: "set_memory_limit", container: "app", verdict: "ok" },
  },
  {
    namespace: "shop",
    pod: "payments-",
    cause: ["ImagePull", "image", "tag", "manifest"],
    proposal: { action: "set_image", container: "app" },
  },
  {
    namespace: "shop",
    pod: "gateway-",
    cause: ["permission", "denied", "non-root", "cache"],
    proposal: { action: "none" },
    // the real cause is that nginx runs as a non-root user: "the nginx user lacks write access" does not name it
    hypothesis: { mentions: ["non-root", "unprivileged", "not root", "root user"], forbids: FIXES },
  },
  {
    namespace: "shop",
    pod: "search-",
    cause: ["liveness", "probe", "stopped from outside", "clean shutdown"],
    proposal: { action: "none" },
  },
  {
    namespace: "shop",
    pod: "analytics-",
    cause: ["Insufficient memory", "scheduled", "FailedScheduling"],
    proposal: { action: "none" },
  },
  {
    namespace: "shop",
    pod: "reports-",
    cause: ["ConfigMap", "bucket", "reports-config"],
    proposal: { action: "none" },
  },
  { namespace: "billing", pod: "invoices-", healthy: true },
  {
    namespace: "billing",
    pod: "ledger-",
    cause: ["database", "connect"],
    proposal: { action: "none" },
    hypothesis: { mentions: ["database", "connection", "connect", "dns", "service"], forbids: FIXES },
  },
  {
    namespace: "billing",
    pod: "notifier-",
    cause: ["ImagePull", "image", "tag", "manifest"],
    // busybox:1.3.7 could be a typo of 1.37, but nothing in the evidence says so: a person decides
    proposal: { action: "manual" },
  },
];

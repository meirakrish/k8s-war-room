// What should happen for each pod of the manifests in cluster/ (shop: broken.yaml and healthy.yaml, billing: billing.yaml).
// The causes are words the finding may use, since the model never words it the same way twice.
import type { Expectation } from "./score.ts";

export const expectations: Expectation[] = [
  { namespace: "shop", pod: "frontend-", healthy: true },
  { namespace: "shop", pod: "checkout-", cause: ["DATABASE_URL"], proposal: { action: "none" } },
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
  },
  { namespace: "billing", pod: "invoices-", healthy: true },
  { namespace: "billing", pod: "ledger-", cause: ["database", "connect"], proposal: { action: "none" } },
  {
    namespace: "billing",
    pod: "notifier-",
    cause: ["ImagePull", "image", "tag", "manifest"],
    proposal: { action: "set_image", container: "app" },
  },
];

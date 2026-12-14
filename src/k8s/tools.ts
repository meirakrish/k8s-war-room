import { type StructuredToolInterface, tool } from "@langchain/core/tools";
import { z } from "zod";
import { kubectl } from "./kubectl.ts";
import { summarizePods } from "./pods.ts";
import { truncateMiddle } from "@meirakrish/llm-kit";
import { MAX_EVENTS, summarizeEvents } from "./events.ts";
import { summarizeWorkload } from "./workload.ts";
import { podLabels, summarizeServices } from "./services.ts";

/**
 * What the model may send as a namespace: a valid Kubernetes name (lowercase letters, digits, '-'; starts and ends
 * with a letter or digit; at most 63 characters).
 */
export const namespaceSchema = z
  .string()
  .describe("The Kubernetes cluster namespace to get pods from")
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Only low case letters, numbers, and dashes allowed")
  .max(63, "Must be at most 63 characters");

/**
 * What the model may send as a pod name. Pod names follow the Kubernetes "DNS subdomain" rules: lowercase letters,
 * digits, '-' and '.'; every dot-separated part starts and ends with a letter or digit; at most 253 characters.
 * TODO: this accepts anything for now.
 */
export const podNameSchema = z
  .string()
  .describe("The Kubernetes cluster pod name to get logs from")
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/,
    "Only low case letters, numbers,dashes and dots are allowed",
  )
  .min(1, "Must not be empty")
  .max(253, "Must be at most 253 characters");

export const listPodToolSchema = z.object({ namespace: namespaceSchema });

/**
 * The `list_pods` tool: what the model calls to see which pods are unhealthy.
 *
 * What happens when the model calls it:
 *   1. The model sends a namespace.
 *   2. The input is checked: only a valid Kubernetes name is accepted.
 *   3. kubectl runs `get pods` in that namespace, as JSON.
 *   4. The JSON is summarized down to the few facts that matter.
 *   5. The summary is returned to the model as text.
 *
 * The tool needs a name, a description (the model reads it), and an input schema (the namespace).
 * It receives the kubectl context when it is created, because kubectl always needs one.
 */
/** The namespace's pods as the cluster gives them, for what the model is not told, such as when each one started. */
export async function readPodList(namespace: string, opts: { context: string }): Promise<unknown> {
  return JSON.parse(await kubectl(["get", "pods", "-n", namespace, "-o", "json"], opts));
}

export const listPodsTool = (_opts: { context: string }): StructuredToolInterface =>
  tool(
    async ({ namespace }: { namespace: string }) => {
      const jsonStr: string = await kubectl(["get", "pods", "-n", namespace, "-o", "json"], _opts);
      const jsonObj = JSON.parse(jsonStr);
      const jsonRes = summarizePods(jsonObj);
      return JSON.stringify(jsonRes);
    },
    {
      name: "list_pods",
      description:
        "Lists the pods in a namespace with their phase, how many containers are ready, and each container's state, " +
        "reason, exit code, restart count, and the reason its previous run ended. " +
        "Call this first, to see which pods are unhealthy. It shows what is wrong, not always why.",
      schema: listPodToolSchema,
    },
  );

const MAX_LOGS_LINES = 100;
const MAX_LOGS_SIZE = 1000;
const LOGS_UNAVAILABLE = "unable to retrieve container logs";

export const podLogsToolSchema = z.object({
  namespace: namespaceSchema,
  pod: podNameSchema,
  previous: z.boolean().optional().describe("Get the previous pod logs"),
});

/**
 * The containers of a pod, init containers first, from the cluster. A name is checked before it reaches kubectl: it
 * comes from the cluster, but a name that looks like a flag must never be passed on.
 */
async function containerNames(
  namespace: string,
  pod: string,
  opts: { context: string },
): Promise<{ name: string; label: string }[]> {
  const path = "jsonpath={.spec.initContainers[*].name}|{.spec.containers[*].name}";
  const out = await kubectl(["get", "pod", pod, "-n", namespace, "-o", path], opts);
  const [first = "", second] = out.split("|");
  const words = (text: string) => text.split(/\s+/).filter(Boolean);
  const containers = [
    ...(second === undefined ? [] : words(first)).map((name) => ({ name, label: "init container" })),
    ...words(second ?? first).map((name) => ({ name, label: "container" })),
  ];
  if (containers.length === 0) {
    throw new Error(`pod ${pod} has no containers listed`);
  }
  for (const { name } of containers) {
    if (!namespaceSchema.safeParse(name).success) {
      throw new Error(`the container name ${JSON.stringify(name)} is not a valid Kubernetes name`);
    }
  }
  return containers;
}

/** One container's log, cut to its own size. Throws when kubectl has no log to give. */
async function containerLog(
  { namespace, pod, container, previous }: { namespace: string; pod: string; container: string; previous?: boolean },
  opts: { context: string },
): Promise<string> {
  const current = ["logs", pod, "-n", namespace, "-c", container, `--tail=${MAX_LOGS_LINES}`];
  let note = "";
  let str: string;
  try {
    str = await kubectl(previous ? [...current, "--previous"] : current, opts);
  } catch (error) {
    // A container that never restarted has no previous run, and kubectl fails instead of printing the sentence.
    if (!previous || !/previous terminated container .* not found/.test(String(error))) throw error;
    str = LOGS_UNAVAILABLE;
  }

  // When a container has just terminated, the previous run's log is already deleted and the log we need is the
  // current one. Which of the two holds the error depends on the container's state, so the tool handles it.
  if (previous && str.startsWith(LOGS_UNAVAILABLE)) {
    note = "[the previous run's log is not available; this is the current container's log]\n";
    str = await kubectl(current, opts);
  }
  // kubectl can exit with success and print this sentence instead of a log.
  // Return it as an error, so the model cannot quote it as a log line.
  if (str.startsWith(LOGS_UNAVAILABLE)) {
    throw new Error(str.trim());
  }
  return note + truncateMiddle(str, MAX_LOGS_SIZE);
}

export const podLogsTool = (_opts: { context: string }): StructuredToolInterface =>
  tool(
    async ({ namespace, pod, previous }: { namespace: string; pod: string; previous?: boolean }) => {
      // A pod can run several containers and the failing one is not always the first, so every container is read.
      const sections: string[] = [];
      const errors: string[] = [];
      for (const { name: container, label } of await containerNames(namespace, pod, _opts)) {
        try {
          sections.push(
            `=== ${label}: ${container} ===\n${await containerLog({ namespace, pod, container, previous }, _opts)}`,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          errors.push(message);
          // the error stays in the container's own section: the others may still have a log
          sections.push(`=== ${label}: ${container} ===\n[no log: ${message}]`);
        }
      }
      // nothing to quote from any container: an error for the model, not a text that looks like a result
      if (errors.length === sections.length) {
        throw new Error(errors.join("; "));
      }
      return sections.join("\n");
    },
    {
      name: "pod_logs",
      description:
        `Reads the last ${MAX_LOGS_LINES} lines of the logs of every container of a pod, each cut to about ${MAX_LOGS_SIZE} characters ` +
        "(start and end are kept) and labeled with the container's name, init containers first. " +
        "Use it after list_pods shows a failing pod, to find out why. The failing container is the one list_pods " +
        "shows as not ready or restarting: read the others as context. " +
        "Set previous to true for a pod that keeps restarting (CrashLoopBackOff): the current container has just started " +
        "and printed little, and the error is in the previous run.",
      schema: podLogsToolSchema,
    },
  );

/**
 * The `get_events` tool: the cluster's own notes about what happened to a namespace, or to one pod.
 * Inputs: a namespace, and optionally a pod name.
 */
export const eventsToolSchema = z.object({
  namespace: namespaceSchema,
  pod: podNameSchema.optional(),
});

export const eventsTool = (_opts: { context: string }): StructuredToolInterface =>
  tool(
    async ({ namespace, pod }: { namespace: string; pod?: string }) => {
      const args = pod
        ? ["events", "--for", `pod/${pod}`, "-n", namespace, "-o", "json"]
        : ["events", "-n", namespace, "-o", "json"];

      const jsonStr: string = await kubectl(args, _opts);
      const jsonObj = JSON.parse(jsonStr);
      const jsonRes = summarizeEvents(jsonObj);

      return JSON.stringify(jsonRes);
    },
    {
      name: "get_events",
      description:
        `Reads the last ${MAX_EVENTS} events (what the cluster itself recorded) for a namespace, or for one pod if you give its name. ` +
        "Each event has a type (Normal or Warning), a reason, the object it is about, a message, a count and when it last happened. " +
        "Use it for a pod that never started or never became ready (Pending, ImagePullBackOff, scheduling or probe failures): " +
        "such a pod has no logs, and its events say why.",
      schema: eventsToolSchema,
    },
  );

/** What the model may send as a Deployment name: a DNS subdomain, which cannot start with a dash, so it cannot be a flag. */
export const workloadNameSchema = z
  .string()
  .describe("The name of the Deployment to read")
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/,
    "Only low case letters, numbers, dashes and dots allowed",
  )
  .max(253, "Must be at most 253 characters");

export const workloadToolSchema = z.object({ namespace: namespaceSchema, deployment: workloadNameSchema });

/** One Deployment, summarized. The tool and the Reviewer's code checks both read it this way. */
export async function readWorkload(namespace: string, deployment: string, opts: { context: string }) {
  const jsonStr: string = await kubectl(["get", "deployment", deployment, "-n", namespace, "-o", "json"], opts);
  return summarizeWorkload(JSON.parse(jsonStr));
}

/**
 * The `get_workload` tool: what the Remediator reads before it proposes a change. It runs `kubectl get deployment` and
 * returns each container's name, image and memory request and limit, and never an environment variable.
 */
export const workloadTool = (_opts: { context: string }): StructuredToolInterface =>
  tool(
    async ({ namespace, deployment }: { namespace: string; deployment: string }) => {
      return JSON.stringify(await readWorkload(namespace, deployment, _opts));
    },
    {
      name: "get_workload",
      description:
        "Reads one Deployment: its replicas, and for each container its name, image and memory request and limit. " +
        "Use it before you propose a change, so the image or the limit you name is the one that is really there. " +
        "It does not show environment variables.",
      schema: workloadToolSchema,
    },
  );

/** A namespace's Services that select pods, and its pods with their labels. */
export async function readServices(namespace: string, opts: { context: string }) {
  const services = summarizeServices(
    JSON.parse(await kubectl(["get", "services", "-n", namespace, "-o", "json"], opts)),
  );
  const pods = podLabels(JSON.parse(await kubectl(["get", "pods", "-n", namespace, "-o", "json"], opts)));
  return { services, pods };
}

/** What the model may send as a Service name. */
const serviceNameSchema = z
  .string()
  .describe("The name of the Service to read")
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Only low case letters, numbers, and dashes allowed")
  .max(63, "Must be at most 63 characters");

export const serviceToolSchema = z.object({ namespace: namespaceSchema, service: serviceNameSchema });

/** The `get_service` tool: one Service's selector beside the labels of the namespace's pods. */
export const serviceTool = (_opts: { context: string }): StructuredToolInterface =>
  tool(
    async ({ namespace, service }: { namespace: string; service: string }) => {
      const { services, pods } = await readServices(namespace, _opts);
      const found = services.find((one) => one.name === service);
      if (!found) {
        throw new Error(`there is no Service ${service} with a selector in ${namespace}`);
      }
      return JSON.stringify({ ...found, pods });
    },
    {
      name: "get_service",
      description:
        "Reads one Service's selector, and the name and labels of every pod in its namespace. " +
        "Use it for a Service that no pod is behind, to see how the labels differ from what it selects.",
      schema: serviceToolSchema,
    },
  );

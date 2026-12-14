export interface ContainerSpecSummary {
  name: string;
  image: string;
  /** Left out when the container does not set it. */
  memoryRequest?: string;
  memoryLimit?: string;
  cpuRequest?: string;
  cpuLimit?: string;
}

export interface WorkloadSummary {
  kind: "Deployment";
  name: string;
  namespace: string;
  replicas: number;
  containers: ContainerSpecSummary[];
}

interface RawContainer {
  name?: unknown;
  image?: unknown;
  resources?: { requests?: { memory?: unknown; cpu?: unknown }; limits?: { memory?: unknown; cpu?: unknown } };
}

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * What the Remediator needs to see of a Deployment before it proposes a change: each container's name, image and memory
 * request and limit. Environment variables are never included, since their values may be secrets, and neither is anything
 * else from the Deployment. Throws if the input is not a Deployment.
 */
export function summarizeWorkload(deployment: unknown): WorkloadSummary {
  const raw = deployment as {
    kind?: unknown;
    metadata?: { name?: unknown; namespace?: unknown };
    spec?: { replicas?: unknown; template?: { spec?: { containers?: unknown } } };
  } | null;
  const name = text(raw?.metadata?.name);
  if (raw?.kind !== "Deployment" || !name) {
    throw new Error("not a Deployment: it has no kind Deployment and a name");
  }

  const containers = raw.spec?.template?.spec?.containers;
  return {
    kind: "Deployment",
    name,
    namespace: text(raw.metadata?.namespace) ?? "",
    replicas: typeof raw.spec?.replicas === "number" ? raw.spec.replicas : 1,
    containers: (Array.isArray(containers) ? (containers as RawContainer[]) : []).map((container) => {
      const memoryRequest = text(container.resources?.requests?.memory);
      const memoryLimit = text(container.resources?.limits?.memory);
      const cpuRequest = text(container.resources?.requests?.cpu);
      const cpuLimit = text(container.resources?.limits?.cpu);
      return {
        name: text(container.name) ?? "",
        image: text(container.image) ?? "",
        ...(memoryRequest && { memoryRequest }),
        ...(memoryLimit && { memoryLimit }),
        ...(cpuRequest && { cpuRequest }),
        ...(cpuLimit && { cpuLimit }),
      };
    }),
  };
}

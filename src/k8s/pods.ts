import { truncateMiddle } from "@meirakrish/llm-kit";

type PodState = "running" | "waiting" | "terminated";

export interface ContainerSummary {
  name: string;
  state: PodState;
  ready: boolean;
  reason?: string;
  message?: string;
  restartCount: number;
  exitCode?: number;
  lastReason?: string;
  lastExitCode?: number;
}

/** What a pod belongs to. A Deployment's pod is owned by a ReplicaSet, and this names the Deployment. */
export interface PodOwner {
  kind: string;
  name: string;
}

export interface PodSummary {
  name: string;
  phase: string;
  /** Left out for a pod that has no owner. */
  owner?: PodOwner;
  readyCount: number;
  totalCount: number;
  containers?: ContainerSummary[];
  /**
   * The init container the pod is stuck on, if any. Init containers run one at a time before the others, so the first
   * one that has not finished is what holds the pod. It is not counted in readyCount or totalCount.
   */
  blockedInit?: ContainerSummary;
}

interface RawState {
  message?: string;
  reason?: string;
  exitCode?: number;
}

interface RawContainerStatus {
  name: string;
  ready: boolean;
  restartCount: number;
  state: Record<string, RawState>;
  lastState?: Record<string, RawState>;
}

interface RawOwnerReference {
  kind: string;
  name: string;
  controller?: boolean;
}

interface RawPod {
  metadata: {
    name: string;
    labels?: Record<string, string>;
    ownerReferences?: RawOwnerReference[] | null;
  };
  status: {
    phase: string;
    containerStatuses?: RawContainerStatus[];
    initContainerStatuses?: RawContainerStatus[];
  };
}

const MAX_MESSAGE_LENGTH = 500;

/**
 * Who owns the pod: the reference marked as its controller, else the first. A ReplicaSet made by a Deployment is named
 * `<deployment>-<pod-template-hash>`, and the pod carries that hash as a label, so when the name ends in the pod's own
 * hash the owner is the Deployment. Otherwise the owner is kept as it is, and nothing is guessed.
 */
function ownerOf(metadata: RawPod["metadata"]): PodOwner | undefined {
  const references = metadata.ownerReferences ?? [];
  const reference = references.find((r) => r.controller) ?? references[0];
  if (!reference) {
    return undefined;
  }

  const hash = metadata.labels?.["pod-template-hash"];
  if (reference.kind === "ReplicaSet" && hash && reference.name.endsWith(`-${hash}`)) {
    return { kind: "Deployment", name: reference.name.slice(0, -(hash.length + 1)) };
  }
  return { kind: reference.kind, name: reference.name };
}

function summarizeContainer(y: RawContainerStatus): ContainerSummary {
  let lastReason: string | undefined;
  let lastExitCode: number | undefined;

  let entry = Object.entries(y.state)[0];
  if (!entry) throw new Error(`container ${y.name} has no state`);
  const [state, details]: [string, RawState] = entry;

  if (y.lastState) {
    let lastEntry = Object.entries(y.lastState)[0];
    if (lastEntry) {
      const [, lastDetails]: [string, RawState] = lastEntry;
      lastReason = lastDetails.reason;
      lastExitCode = lastDetails.exitCode;
    }
  }

  const cs: ContainerSummary = {
    name: y.name,
    state: state as PodState,
    ready: y.ready,
    restartCount: y.restartCount,
  };

  if (details.message) {
    cs.message = truncateMiddle(details.message, MAX_MESSAGE_LENGTH);
  }
  if (typeof details.exitCode !== "undefined") {
    cs.exitCode = details.exitCode;
  }
  if (details.reason) {
    cs.reason = details.reason;
  }

  if (lastReason) {
    cs.lastReason = lastReason;
  }

  if (typeof lastExitCode !== "undefined") {
    cs.lastExitCode = lastExitCode;
  }

  return cs;
}

/** Finished well, or (for a sidecar, an init container that keeps running) ready. */
const isDone = (y: RawContainerStatus): boolean => y.ready || y.state["terminated"]?.exitCode === 0;

export const summarizePods = (podList: { items: RawPod[] }): PodSummary[] => {
  const xx = podList.items.map((x) => {
    const owner = ownerOf(x.metadata);
    const init = x.status.initContainerStatuses?.find((y) => !isDone(y));
    return {
      name: x.metadata.name,
      phase: x.status.phase,
      ...(owner && { owner }),
      ...(init && { blockedInit: summarizeContainer(init) }),
      containers: !x.status.containerStatuses ? undefined : x.status.containerStatuses.map(summarizeContainer),
    };
  });

  const ps: PodSummary[] = [];

  for (const yy of xx) {
    const readyCount = yy.containers ? yy.containers.filter((z) => z.ready).length : 0;
    const totalCount = yy.containers ? yy.containers.length : 0;
    ps.push({ ...yy, readyCount, totalCount });
  }

  return ps;
};

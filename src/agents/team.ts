// Who is on the team and which tools each one has, for the page. The model agents' tools are read from the roster itself,
// so the page cannot drift from what the agents are really given. Only the roles are written here.
import { createMemoryBoard } from "../board/memory.ts";
import { listPodsTool } from "../k8s/tools.ts";
import { lookupTaskDescription } from "./lookup.ts";
import { createWorkers } from "./roster.ts";

export interface TeamAgent {
  name: string;
  role: string;
  /** False for Triage, which is plain code. */
  usesModel: boolean;
  tools: string[];
}

export interface Team {
  agents: TeamAgent[];
  tools: { name: string; description: string }[];
}

const ROLES: Record<string, string> = {
  logs: "Reads the logs of a pod whose container has run, and reports the cause with its evidence.",
  events: "Reads the events of a pod that never started, and reports the cause with its evidence.",
  services: "Looks into a Service that no pod is behind, by comparing what it selects with the pods' labels.",
  web: "Searches the web for an error the others quoted. Its explanation is marked unverified.",
  remediator: "Reads the Deployment and proposes a fix. It changes nothing.",
  reviewer: "Checks the proposal against the Deployment, and passes or blocks it.",
};

export function describeTeam(): Team {
  // Building a tool runs nothing: the context and the key are never used.
  const workers = createWorkers({ context: "unused", skills: [], apiKey: "unused" });
  // The web, remediator and reviewer tools are built from their task, so each is given a task of the right shape.
  const description = `${lookupTaskDescription("ns", "pod", "error")}`;
  const task = (agent: string) => ({
    id: "t",
    type: "triage",
    forAgent: agent,
    author: "triage",
    status: "inProgress" as const,
    description: agent === "web" ? description : "Namespace: ns, Pod: pod, owner: Deployment/name",
  });

  const listPods = listPodsTool({ context: "unused" });
  const tools = new Map([[listPods.name, listPods.description]]);
  const agents: TeamAgent[] = [
    {
      name: "triage",
      role: "Lists the pods and makes a task for each unhealthy one. Plain code, no model.",
      usesModel: false,
      tools: [listPods.name],
    },
    ...workers.map((worker) => {
      const given = worker.tools({ board: createMemoryBoard(), task: task(worker.name) });
      for (const tool of given) tools.set(tool.name, tool.description);
      return {
        name: worker.name,
        role: ROLES[worker.name] ?? "",
        usesModel: true,
        tools: given.map((tool) => tool.name),
      };
    }),
  ];

  return { agents, tools: [...tools].map(([name, text]) => ({ name, description: text })) };
}

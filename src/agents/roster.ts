// The model agents, in the order the run gives them their tasks. Logs and events come first, because they are the
// ones that create lookup tasks, and the web agent must come after them to find those tasks on the board. The
// remediator comes after them: its tasks are made once everything else is known about a pod. The reviewer is last: its
// tasks are made once the remediator has delivered a proposal.
import { submitFindingTool, submitHypothesisTool } from "../board/tools.ts";
import { eventsTool, podLogsTool, readWorkload, serviceTool, workloadTool } from "../k8s/tools.ts";
import { proposeFixTool } from "../remediation/tools.ts";
import { submitReviewTool } from "../remediation/review.ts";
import { proposalChecker } from "../remediation/checks.ts";
import type { Skill } from "../skills/loader.ts";
import { loadSkillTool } from "../skills/tool.ts";
import { webSearchTool } from "../web/tools.ts";
import { eventsSystemPrompt } from "./events.ts";
import { servicesSystemPrompt } from "./services.ts";
import { logsSystemPrompt } from "./logs.ts";
import { queryFromLookupTask } from "./lookup.ts";
import { remediationTarget } from "./remediation.ts";
import { remediatorSystemPrompt } from "./remediator.ts";
import { reviewerSystemPrompt } from "./reviewer.ts";
import { webSystemPrompt } from "./web.ts";
import type { WorkerAgent } from "./workers.ts";

export interface RosterOptions {
  /** The kubectl context the cluster tools use. */
  context: string;
  skills: Skill[];
  /** The Brave Search API key. Without it the web agent cannot work, so creating the roster throws. */
  apiKey: string;
  /** Replaces the real `fetch` in the web search, for tests. */
  fetch?: typeof fetch;
}

export const createWorkers = (opts: RosterOptions): WorkerAgent[] => {
  if (!opts.apiKey) {
    throw new Error("BRAVE_API_KEY is not set. Put it in .env (see the README), or set it in the environment.");
  }

  const logs = podLogsTool({ context: opts.context });
  const events = eventsTool({ context: opts.context });
  const service = serviceTool({ context: opts.context });

  return [
    {
      name: "logs",
      systemPrompt: logsSystemPrompt,
      tools: ({ board, task }) => [
        logs,
        loadSkillTool(opts.skills),
        submitFindingTool({ board, agent: "logs", taskId: task.id }),
      ],
    },
    {
      name: "events",
      systemPrompt: eventsSystemPrompt,
      tools: ({ board, task }) => [
        events,
        loadSkillTool(opts.skills),
        submitFindingTool({ board, agent: "events", taskId: task.id }),
      ],
    },
    {
      name: "services",
      systemPrompt: servicesSystemPrompt,
      tools: ({ board, task }) => [
        service,
        loadSkillTool(opts.skills),
        submitFindingTool({ board, agent: "services", taskId: task.id }),
      ],
    },
    {
      name: "web",
      systemPrompt: webSystemPrompt,
      tools: ({ board, task }) => {
        const query = queryFromLookupTask(task.description);
        if (!query) {
          throw new Error(`Task ${task.id} is for the web agent but holds no query to search for`);
        }
        // The links in the hypothesis are the ones the search returned, not ones the model typed.
        let links: string[] | undefined;
        return [
          webSearchTool({
            apiKey: opts.apiKey,
            query,
            fetch: opts.fetch,
            onResults: (results) => (links = results.map((r) => r.url)),
          }),
          submitHypothesisTool({ board, agent: "web", taskId: task.id, sources: () => links }),
        ];
      },
    },
    {
      name: "remediator",
      systemPrompt: remediatorSystemPrompt,
      tools: ({ board, task }) => {
        const target = remediationTarget(task.description);
        if (!target) {
          throw new Error(`Task ${task.id} is for the remediator but names no Deployment to propose a change for`);
        }
        return [
          workloadTool({ context: opts.context }),
          proposeFixTool({ board, agent: "remediator", taskId: task.id, target }),
        ];
      },
    },
    {
      name: "reviewer",
      systemPrompt: reviewerSystemPrompt,
      tools: ({ board, task }) => {
        const target = remediationTarget(task.description);
        if (!target) {
          throw new Error(`Task ${task.id} is for the reviewer but names no Deployment to review a proposal for`);
        }
        return [
          workloadTool({ context: opts.context }),
          submitReviewTool({
            board,
            agent: "reviewer",
            taskId: task.id,
            checks: proposalChecker({
              board,
              taskId: task.id,
              getWorkload: (namespace, name) => readWorkload(namespace, name, opts),
            }),
          }),
        ];
      },
    },
  ];
};

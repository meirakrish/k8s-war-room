// A proposal is what the Remediator suggests, as data. A model never types the command: it fills in these fields, each is
// checked against a strict pattern, and code builds the command from them, for a person to copy and run. Nothing in this
// project runs it.
import { z } from "zod";
import type { Post } from "../board/types.ts";
import { namespaceSchema } from "../k8s/tools.ts";

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const dnsSubdomain = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
// A memory limit in whole mebibytes or gibibytes, from 1 up to 999999: 128Mi, 2Gi.
const memoryLimit = /^[1-9]\d{0,5}(?:Mi|Gi)$/;
// An image reference: an optional registry (with a port), a path, an optional tag, an optional digest.
const part = "[a-z0-9]+(?:[._-][a-z0-9]+)*";
const imageReference = new RegExp(
  `^(?:${part}(?::\\d{1,5})?/)?(?:${part}/)*${part}(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$`,
);

const text = z.string().min(5).max(500);
const container = z.string().max(63).regex(dnsLabel);

/** What the proposal changes. Anything else is not on the list, and a person has to do it. */
const changeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set_memory_limit"), container, memory: z.string().regex(memoryLimit) }).strict(),
  z.object({ action: z.literal("set_image"), container, image: z.string().max(255).regex(imageReference) }).strict(),
  /** Nothing to run: the fix needs a decision, such as a value nobody can invent. */
  z.object({ action: z.literal("manual") }).strict(),
]);

export const proposalSchema = z
  .object({
    namespace: namespaceSchema,
    /** The Deployment to change. */
    workload: z.string().max(253).regex(dnsSubdomain),
    summary: text,
    reason: text,
    risk: text,
    change: changeSchema,
  })
  .strict();

export type Proposal = z.infer<typeof proposalSchema>;

/** The word as a shell reads it: left as it is when it is plain, else in single quotes with any quote inside escaped. */
export function shellQuote(word: string): string {
  return /^[A-Za-z0-9._@:/=+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command that makes the change, for a person to copy and run. It names the context and the namespace, and it changes
 * one thing. A manual proposal has none. Every field was checked by the schema, and the context is quoted for a shell.
 */
export function commandFor(proposal: Proposal, context: string): string | undefined {
  const { namespace, workload, change } = proposal;
  const where = `kubectl --context ${shellQuote(context)} -n ${namespace}`;

  switch (change.action) {
    case "set_memory_limit":
      return `${where} set resources deployment/${workload} -c ${change.container} --limits=memory=${change.memory}`;
    case "set_image":
      return `${where} set image deployment/${workload} ${change.container}=${change.image}`;
    case "manual":
      return undefined;
  }
}

/** The post that carries a proposal on the board: readable text, and the fields as JSON, with no command. */
export function proposalToPost(proposal: Proposal): { type: "decision"; text: string; evidence: string } {
  return {
    type: "decision",
    text: `Proposal: ${proposal.summary}\nWhy: ${proposal.reason}\nRisk: ${proposal.risk}`,
    evidence: JSON.stringify(proposal),
  };
}

/**
 * The proposal a post carries, or undefined if it carries none. The fields are read from the evidence, never from the text,
 * and checked again by the schema, so a post written by anything else cannot put something into a command.
 */
export function proposalFromPost(post: Post): Proposal | undefined {
  if (post.type !== "decision") {
    return undefined;
  }
  try {
    const parsed = proposalSchema.safeParse(JSON.parse(post.evidence));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

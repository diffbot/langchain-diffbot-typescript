import { z } from "zod/v3";
import { APIError, AuthError, dql, RateLimitError, type DiffbotClient } from "@diffbot/typescript";
import { StructuredTool, type ToolParams } from "@langchain/core/tools";
import type { InferInteropZodInput, InferInteropZodOutput } from "@langchain/core/utils/types";
import { assertClient, type DiffbotComponentFields } from "../base.js";

const schema = z.object({
  queries: z
    .array(z.string())
    .max(20)
    .describe(
      "DQL query variants to probe (at most 20). Each is run with size=0 (hit count only).",
    ),
  workers: z.number().int().min(1).max(16).default(8).describe("Max concurrent requests (1-16)."),
});

/* One probed query and its match count (`null` when the response carried none). */
export interface DQLProbeResult {
  query: string;
  hits: unknown;
  /* Set when Diffbot rejected this query. */
  error?: string;
}

export interface DiffbotDQLProbeToolFields extends ToolParams, DiffbotComponentFields {}

/*
  Tool that probes DQL query variants in parallel, returning hit counts only.

  Each query runs with `size: 0`, so the response carries the match count but no
  entity data — cheap and fast. Use it to check a query's selectivity (too
  broad? too narrow?) and compare variants before committing to a full
  `diffbot_knowledge_graph` query.

  Calls the SDK's `dql()` per query rather than `dqlParallel()`, which rejects
  the whole batch when any one query is invalid.
*/
export class DiffbotDQLProbeTool extends StructuredTool<
  typeof schema,
  InferInteropZodOutput<typeof schema>,
  InferInteropZodInput<typeof schema>,
  DQLProbeResult[]
> {
  static lc_name(): string {
    return "DiffbotDQLProbeTool";
  }

  override get lc_namespace(): string[] {
    return ["langchain", "tools", "diffbot"];
  }

  name = "diffbot_dql_probe";

  description =
    "Probe one or more DQL query variants in parallel and get the hit count " +
    "for each (size=0, no entity data). Use to validate that a query is " +
    "well-shaped — not matching zero results or millions — before running it. " +
    "A rejected query comes back with an `error` instead of a hit count.";

  schema = schema;

  client: DiffbotClient;

  constructor(fields: DiffbotDQLProbeToolFields) {
    super(fields);
    this.client = assertClient(fields.client);
  }

  async _call({
    queries,
    workers,
  }: InferInteropZodOutput<typeof schema>): Promise<DQLProbeResult[]> {
    const results = new Array<DQLProbeResult>(queries.length);
    let next = 0;
    let failed = false;
    const worker = async (): Promise<void> => {
      while (!failed && next < queries.length) {
        const i = next++;
        try {
          results[i] = await this.probe(queries[i]!);
        } catch (e) {
          failed = true;
          throw e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, queries.length) }, worker));
    return results;
  }

  private async probe(query: string): Promise<DQLProbeResult> {
    try {
      const result: unknown = await dql(this.client, query, { size: 0 });
      /* A non-JSON body (raw bytes) has no hit count: report `null`, don't invent one. */
      const hits =
        result && typeof result === "object" && !(result instanceof Uint8Array)
          ? ((result as Record<string, unknown>).hits ?? null)
          : null;
      return { query, hits };
    } catch (e) {
      /* Auth and rate-limit failures are infra problems, not a property of the query. */
      if (e instanceof APIError && !(e instanceof AuthError) && !(e instanceof RateLimitError)) {
        return { query, hits: null, error: e.message };
      }
      throw e;
    }
  }
}

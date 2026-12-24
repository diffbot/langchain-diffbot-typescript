import { dql, type DiffbotClient, type JsonObject } from "@diffbot/typescript";
import { StructuredTool, type ToolParams } from "@langchain/core/tools";
import type { InferInteropZodOutput } from "@langchain/core/utils/types";
import { z } from "zod/v3";
import { assertCap, assertClient, type DiffbotComponentFields } from "../base.js";

const schema = z.object({
  query: z.string().describe('DQL query, e.g. `type:Organization name:"Diffbot"`.'),
  size: z.number().int().min(1).max(100).default(10).describe("Max results (1-100)."),
  /* Python names this `from_` to dodge the keyword; TypeScript can use `from`. */
  from: z.number().int().min(0).default(0).describe("Result offset (0 or more)."),
  filter: z.string().optional().describe("Optional DQL filter expression."),
});

const DEFAULT_MAX_OUTPUT_CHARS = 100_000;

export interface DiffbotKnowledgeGraphToolFields extends ToolParams, DiffbotComponentFields {
  /*
    Allowlist of top-level entity keys to keep, as on the retriever. Each hit is
    then `{score, entity}`. Undefined returns hits as Diffbot sent them.
  */
  fields?: string[];
  /*
    Longest response, measured as JSON. Whole hits are dropped from the end of
    `data` until it fits, and `truncated: true` is set. Defaults to 100000;
    `Infinity` turns the cap off.
  */
  maxOutputChars?: number;
}

/*
  Tool that runs a DQL query against the Diffbot Knowledge Graph.

  Returns the response object (with `data`, `hits`, etc.), narrowed by `fields`
  and capped at `maxOutputChars`. For LangChain
  `Document` output use `DiffbotKnowledgeGraphRetriever` instead.

  Best for agents that have been instructed in DQL syntax.
*/
export class DiffbotKnowledgeGraphTool extends StructuredTool<
  typeof schema,
  InferInteropZodOutput<typeof schema>,
  z.input<typeof schema>,
  JsonObject
> {
  static lc_name(): string {
    return "DiffbotKnowledgeGraphTool";
  }

  /* An accessor, not a field: the base class declares `lc_namespace` as a getter. */
  override get lc_namespace(): string[] {
    return ["langchain", "tools", "diffbot"];
  }

  name = "diffbot_knowledge_graph";

  description =
    "Query the Diffbot Knowledge Graph with a DQL expression " +
    '(e.g. `type:Organization location.city.name:"Boston"`). ' +
    "Returns the raw response — use only if you know DQL syntax. " +
    "If `truncated` is true, hits were dropped to limit the output size; " +
    "request the rest with `from`, or ask for less.";

  schema = schema;

  client: DiffbotClient;
  fields?: string[];
  maxOutputChars: number;

  constructor(fields: DiffbotKnowledgeGraphToolFields) {
    super(fields);
    this.client = assertClient(fields.client);
    this.fields = fields.fields;
    this.maxOutputChars = assertCap(
      fields.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS,
      "maxOutputChars",
    );
  }

  async _call(input: InferInteropZodOutput<typeof schema>): Promise<JsonObject> {
    const body = await dql(this.client, input.query, {
      size: input.size,
      from: input.from,
      ...(input.filter !== undefined ? { filter: input.filter } : {}),
    });

    if (body instanceof Uint8Array || typeof body !== "object" || body === null) {
      throw new TypeError("Unexpected non-JSON DQL response.");
    }
    return this.capOutput(this.project(body));
  }

  private project(body: JsonObject): JsonObject {
    const fields = this.fields;
    if (!fields || !Array.isArray(body.data)) return body;
    const data = (body.data as JsonObject[]).map((hit) => {
      /* Same fallback as the retriever: some shapes are flat entities. */
      const nested = typeof hit.entity === "object" && hit.entity !== null;
      const entity = (nested ? hit.entity : hit) as JsonObject;
      const kept = Object.fromEntries(
        fields.filter((key) => key in entity).map((key) => [key, entity[key]]),
      );
      return "score" in hit ? { score: hit.score, entity: kept } : { entity: kept };
    });
    return { ...body, data };
  }

  private capOutput(body: JsonObject): JsonObject {
    if (!Array.isArray(body.data) || JSON.stringify(body).length <= this.maxOutputChars) {
      return body;
    }
    let length = JSON.stringify({ ...body, data: [], truncated: true }).length;
    let kept = 0;
    for (const hit of body.data) {
      /* + 1 for the separating comma. */
      length += JSON.stringify(hit).length + 1;
      if (length > this.maxOutputChars) break;
      kept += 1;
    }
    return { ...body, data: body.data.slice(0, kept), truncated: true };
  }
}

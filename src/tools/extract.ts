import {
  extract,
  ExtractionError,
  type DiffbotClient,
  type ExtractOptions,
} from "@diffbot/typescript";
import { StructuredTool, type ToolParams } from "@langchain/core/tools";
import type { InferInteropZodOutput } from "@langchain/core/utils/types";
import { z } from "zod/v3";
import {
  assertCap,
  assertClient,
  assertExtractApi,
  EXTRACT_APIS,
  normalizeExtractUrl,
  shapeExtractResponse,
  type DiffbotComponentFields,
  type ShapedExtractResponse,
} from "../base.js";

/* Built per instance: the allowed `api` names include the developer's `customApis`. */
function buildSchema(apis: [string, ...string[]]) {
  return z.object({
    url: z
      .string()
      .superRefine((url, ctx) => {
        try {
          normalizeExtractUrl(url);
        } catch (e) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: (e as Error).message });
        }
      })
      .describe("http(s) URL to extract structured content from."),
    api: z
      .enum(apis)
      .default("analyze")
      .describe("Diffbot extract API to call. Defaults to `analyze` (auto-detects content type)."),
    fmt: z
      .enum(["markdown", "text"])
      .default("markdown")
      .describe("Output format. `markdown` uses Diffbot's LLM-optimized mode."),
  });
}

type Schema = ReturnType<typeof buildSchema>;

const DEFAULT_MAX_CONTENT_CHARS = 50_000;

/* Returned instead of the shaped response when Diffbot could not read the page. */
export interface DiffbotExtractToolError {
  error: string;
  errorCode: number;
}

export type DiffbotExtractToolOutput =
  /* `truncated` is set only when `content` was cut to `maxContentChars`. */
  (ShapedExtractResponse & { truncated?: true }) | DiffbotExtractToolError;

export interface DiffbotExtractToolFields extends ToolParams, DiffbotComponentFields {
  /*
    SDK `ExtractOptions` (`timeout`, `mode`, `fields`, `fallback`, `paging`, ...)
    applied to every call. Fixed at construction rather than exposed in the call
    schema: they are operator knobs. The agent picks `url`, `api` and `fmt`.
  */
  extractOptions?: ExtractOptions;
  /*
    Names of your Diffbot Custom APIs that the agent may pass as `api`, on top of
    the built-in ones.
  */
  customApis?: string[];
  /* Longest `content` returned. Defaults to 50000; `Infinity` turns the cap off. */
  maxContentChars?: number;
}

/*
  Tool that extracts structured content from a URL via Diffbot's analyze API.

  Returns a small object so the agent doesn't have to wade through the full raw
  response. On extraction failure (a 200 response with an `errorCode` body)
  returns a structured error object instead of throwing, so the agent can react.
  Auth / rate-limit errors propagate as exceptions — those are infra problems,
  not per-call signals.
*/
export class DiffbotExtractTool extends StructuredTool<
  Schema,
  InferInteropZodOutput<Schema>,
  z.input<Schema>,
  DiffbotExtractToolOutput
> {
  static lc_name(): string {
    return "DiffbotExtractTool";
  }

  /* An accessor, not a field: the base class declares `lc_namespace` as a getter. */
  override get lc_namespace(): string[] {
    return ["langchain", "tools", "diffbot"];
  }

  name = "diffbot_extract";

  description =
    "Extract structured content (title, text, type, resolved URL) from a " +
    "single web page. Use for reading the contents of a known URL.";

  schema: Schema;

  client: DiffbotClient;
  extractOptions?: ExtractOptions;
  maxContentChars: number;

  constructor(fields: DiffbotExtractToolFields) {
    super(fields);
    this.client = assertClient(fields.client);
    this.extractOptions = fields.extractOptions;
    this.maxContentChars = assertCap(
      fields.maxContentChars ?? DEFAULT_MAX_CONTENT_CHARS,
      "maxContentChars",
    );
    this.schema = buildSchema([
      ...EXTRACT_APIS,
      ...(fields.customApis ?? []).map(assertExtractApi),
    ]);
  }

  async _call(input: InferInteropZodOutput<Schema>): Promise<DiffbotExtractToolOutput> {
    try {
      const url = normalizeExtractUrl(input.url);
      const raw = await extract(this.client, url, input.api, input.fmt, this.extractOptions);
      const shaped = shapeExtractResponse(raw);
      if (shaped.content.length <= this.maxContentChars) return shaped;
      /* Never end on half of a surrogate pair; some model APIs reject the request. */
      const content = shaped.content.slice(0, this.maxContentChars).replace(/[\uD800-\uDBFF]$/, "");
      return { ...shaped, content, truncated: true };
    } catch (e) {
      /*
        Only extraction failures become data. AuthError / RateLimitError keep
        propagating — those are infra problems, not per-call signals.
      */
      if (e instanceof ExtractionError) {
        return { error: e.message, errorCode: e.errorCode };
      }
      throw e;
    }
  }
}

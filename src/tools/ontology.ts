import { z } from "zod/v3";
import { Ontology, OntologyStore, type DiffbotClient } from "@diffbot/typescript";
import { StructuredTool, type ToolParams } from "@langchain/core/tools";
import type { InferInteropZodInput, InferInteropZodOutput } from "@langchain/core/utils/types";
import { assertCap, assertClient, type DiffbotComponentFields } from "../base.js";

const PATTERN_SYNTAX =
  "Plain text, with optional `|` (either), leading `^` (starts with) and " +
  "trailing `$` (ends with); at most 100 characters. Other regex syntax is not supported.";

const MAX_PATTERN_LENGTH = 100;

const DEFAULT_MAX_ITEMS = 200;

const schema = z.object({
  op: z
    .enum(["types", "composites", "enums", "taxonomies", "fields", "taxonomy", "enum", "search"])
    .describe(
      "Which part of the ontology to inspect: `types`/`composites`/`enums`/" +
        "`taxonomies` list names; `fields` lists the fields of a type or " +
        "composite; `taxonomy`/`enum` list a named taxonomy's/enum's values; " +
        "`search` matches any name anywhere in the ontology.",
    ),
  name: z
    .string()
    .optional()
    .describe(
      "Target name for `fields` (a type/composite), `taxonomy`, or `enum`; " +
        "the text to match for `search`. Unused by the list ops.",
    ),
  search: z
    .string()
    .optional()
    .describe(
      "Optional case-insensitive text to filter the results of any op except " +
        "`search`. " +
        PATTERN_SYNTAX,
    ),
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Discard the cached ontology and re-fetch it before running this op. " +
        "The ontology changes rarely; leave this unset unless a previous " +
        "answer looks stale.",
    ),
});

/* A recoverable failure, handed back to the agent instead of thrown. */
export interface OntologyLookupError {
  error: string;
  hint: string;
}

/* What {@link DiffbotOntologyTool} returns: a name list, or a recoverable error. */
export type OntologyLookupResult = string[] | OntologyLookupError;

const HINT =
  "Valid ops: types, composites, enums, taxonomies, fields, " +
  "taxonomy, enum, search. List names first (e.g. op='types') " +
  "before drilling into fields/taxonomy/enum.";

/*
  The SDK compiles filter text with `new RegExp`, and it runs synchronously over
  thousands of names, so a model-supplied pattern with nested quantifiers blocks
  the whole process. Only literal alternatives with anchors get through.
*/
function toSafePattern(pattern: string): string {
  const unsupported =
    pattern.length > MAX_PATTERN_LENGTH ||
    pattern.split("|").some((part) => /[\\^$.*+?()[\]{}]/.test(part.replace(/^\^|\$$/g, "")));
  if (unsupported) {
    throw new Error(`Unsupported search pattern. ${PATTERN_SYNTAX}`);
  }
  return pattern;
}

/*
  Run one ontology navigation op, returning a list or a recoverable error object.

  Unknown type/taxonomy/enum names and missing-argument errors are returned as
  `{error, hint}` so the agent can correct itself and retry rather than the tool
  call raising. The SDK's `Ontology` throws plain `Error`s, so this catches
  broadly rather than matching on an error class.
*/
function ontologyLookup(
  ont: Ontology,
  op: string,
  name: string | undefined,
  search: string | undefined,
): OntologyLookupResult {
  try {
    const filter = search ? toSafePattern(search) : undefined;
    /* The SDK only filters `fields` and `taxonomy`; filter the other lists here. */
    const matching = (names: string[]): string[] => {
      if (!filter) return names;
      const regex = new RegExp(filter, "i");
      return names.filter((n) => regex.test(n));
    };
    switch (op) {
      case "types":
        return matching(ont.types());
      case "composites":
        return matching(ont.composites());
      case "enums":
        return matching(ont.enums());
      case "taxonomies":
        return matching(ont.taxonomies());
      case "fields": {
        if (!name) {
          throw new Error("op='fields' requires `name` (the entity type or composite).");
        }
        const fields = ont.fieldsFor(name);
        return Ontology.filterFields(fields, filter).map(([n, m]) => Ontology.formatField(n, m));
      }
      case "taxonomy": {
        if (!name) {
          throw new Error("op='taxonomy' requires `name` (the taxonomy).");
        }
        return ont.taxonomyValues(name, filter);
      }
      case "enum": {
        if (!name) {
          throw new Error("op='enum' requires `name` (the enum).");
        }
        return matching(ont.enumValues(name));
      }
      case "search": {
        if (!name) {
          throw new Error("op='search' requires `name` (the text to match).");
        }
        return ont.findNamed(toSafePattern(name));
      }
      default:
        throw new Error(`Unknown op '${op}'.`);
    }
  } catch (exc) {
    return {
      error: exc instanceof Error ? exc.message : String(exc),
      hint: HINT,
    };
  }
}

export interface DiffbotOntologyToolFields extends ToolParams, DiffbotComponentFields {
  /*
    Defaults to `new OntologyStore(client)` — an in-memory cache for the
    life of this tool instance, matching the tool's prior built-in behavior.
    In a Cloudflare Worker, where isolates are recycled between requests,
    pass a durable store instead: `new KVOntologyStore(client, env.ONTOLOGY)`.
  */
  ontologyStore?: OntologyStore;
  /*
    Most names returned per call; a final entry says how many were left out.
    Defaults to 200; `Infinity` turns the cap off.
  */
  maxItems?: number;
}

/*
  Tool that navigates the Diffbot Knowledge Graph ontology.

  Lets an agent discover real entity types, field paths, taxonomy values, and
  enum values *before* writing a DQL query — so it constructs valid queries
  instead of guessing field names. Fetching and caching the ontology is the
  SDK's `OntologyStore`'s job, not this tool's — this tool just calls
  `ontologyStore.load({ refresh })`.
*/
export class DiffbotOntologyTool extends StructuredTool<
  typeof schema,
  InferInteropZodOutput<typeof schema>,
  InferInteropZodInput<typeof schema>,
  OntologyLookupResult
> {
  static lc_name(): string {
    return "DiffbotOntologyTool";
  }

  override get lc_namespace(): string[] {
    return ["langchain", "tools", "diffbot"];
  }

  name = "diffbot_ontology";

  description =
    "Inspect the Diffbot Knowledge Graph schema to build valid DQL. Ops: " +
    "`types`/`composites`/`enums`/`taxonomies` (list names), `fields` " +
    "(fields of a type/composite — pass `name`), `taxonomy`/`enum` (values " +
    "of a named taxonomy/enum — pass `name`), `search` (match text against " +
    "all names — pass it as `name`). Long lists are cut off; narrow them. " +
    "Look fields up here before writing a DQL query.";

  schema = schema;

  client: DiffbotClient;
  ontologyStore: OntologyStore;
  maxItems: number;

  constructor(fields: DiffbotOntologyToolFields) {
    super(fields);
    this.client = assertClient(fields.client);
    this.ontologyStore = fields.ontologyStore ?? new OntologyStore(this.client);
    this.maxItems = assertCap(fields.maxItems ?? DEFAULT_MAX_ITEMS, "maxItems");
  }

  async _call({
    op,
    name,
    search,
    refresh,
  }: InferInteropZodOutput<typeof schema>): Promise<OntologyLookupResult> {
    const ont = await this.ontologyStore.load({ refresh });
    const result = ontologyLookup(ont, op, name, search);
    if (!Array.isArray(result)) return result;
    /* Claude reads an empty array as a blank tool result, so say so in words. */
    if (result.length === 0) return { error: "No matches", hint: HINT };
    if (result.length <= this.maxItems) return result;
    const narrow = op === "search" ? "a more specific `name`" : "`search`";
    return [
      ...result.slice(0, this.maxItems),
      `... ${result.length - this.maxItems} more, narrow with ${narrow}`,
    ];
  }
}

/*
  Chat model backed by Diffbot's LLM RAG (`ask`) endpoint.

  The SDK streams tokens natively, so this class implements
  `_streamResponseChunks`. `_generate` drains that stream and aggregates it
  into a single `ChatGeneration`. `stop` is accepted (as part of the parsed
  call options) but ignored — the endpoint takes only messages.

  Client-only, like every component in this package: build a `DiffbotClient`
  and pass it in. There are no fields beyond `client` — the SDK's `ask`
  hardcodes `model: "diffbot-small-xl"` and `stream: true` and exposes no
  other knobs.
*/

import { ask, type ChatMessage, type ChatRole, type DiffbotClient } from "@diffbot/typescript";
import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import {
  BaseChatModel,
  type BaseChatModelParams,
} from "@langchain/core/language_models/chat_models";
import { AIMessage, AIMessageChunk, type BaseMessage } from "@langchain/core/messages";
import { ChatGenerationChunk, type ChatResult } from "@langchain/core/outputs";
import { assertClient, type DiffbotComponentFields } from "./base.js";

function toDiffbotMessages(messages: BaseMessage[]): ChatMessage[] {
  return messages.map((message) => {
    let role: ChatRole;
    switch (message.getType()) {
      case "human":
        role = "user";
        break;
      case "ai":
        role = "assistant";
        break;
      case "system":
        role = "system";
        break;
      default:
        /*
          The endpoint only knows system/user/assistant, so anything exotic
          (tool, function, ...) is sent as a user turn.
        */
        role = "user";
    }
    return { role, content: toText(message) };
  });
}

/* Content block types that carry something the text-only endpoint can't receive. */
const UNSUPPORTED_BLOCKS = new Set([
  "image",
  "image_url",
  "audio",
  "input_audio",
  "video",
  "file",
  "document",
]);

function toText(message: BaseMessage): string {
  if (typeof message.content !== "string") {
    const block = message.content.find((b) => UNSUPPORTED_BLOCKS.has(String(b.type)));
    if (block) {
      throw new Error(`ChatDiffbot only accepts text content, got a "${block.type}" block.`);
    }
  }
  return message.text;
}

export interface ChatDiffbotFields extends BaseChatModelParams, DiffbotComponentFields {}

/*
  Chat model that calls Diffbot's LLM RAG (`ask`) endpoint.

  Example:
    const llm = new ChatDiffbot({ client: new DiffbotClient({ token: ... }) });
    await llm.invoke("What's the capital of France?");
*/
export class ChatDiffbot extends BaseChatModel {
  static lc_name(): string {
    return "ChatDiffbot";
  }

  lc_namespace = ["langchain", "chat_models", "diffbot"];

  client: DiffbotClient;

  constructor(fields: ChatDiffbotFields) {
    super(fields);
    this.client = assertClient(fields.client);
  }

  _llmType(): string {
    return "diffbot";
  }

  async *_streamResponseChunks(
    messages: BaseMessage[],
    options: this["ParsedCallOptions"],
    runManager?: CallbackManagerForLLMRun,
  ): AsyncGenerator<ChatGenerationChunk> {
    const payload = toDiffbotMessages(messages);
    /* The SDK takes no AbortSignal, so cancellation is checked between chunks. */
    options.signal?.throwIfAborted();
    let empty = true;
    for await (const chunk of ask(this.client, payload)) {
      options.signal?.throwIfAborted();
      empty = false;
      await runManager?.handleLLMNewToken(chunk);
      yield new ChatGenerationChunk({
        message: new AIMessageChunk({ content: chunk }),
        text: chunk,
      });
    }
    /* The SDK drops stream lines it can't read, so an error event looks like silence. */
    if (empty) {
      throw new Error(
        "Diffbot ask returned an empty answer; the stream may have carried an error.",
      );
    }
  }

  async _generate(
    messages: BaseMessage[],
    options: this["ParsedCallOptions"],
    runManager?: CallbackManagerForLLMRun,
  ): Promise<ChatResult> {
    let text = "";
    for await (const chunk of this._streamResponseChunks(messages, options, runManager)) {
      text += chunk.text;
    }
    return {
      generations: [{ message: new AIMessage({ content: text }), text }],
    };
  }
}

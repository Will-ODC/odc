import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ChatAttachment, ChatMessage, Poll } from "./domain.js";
import type { LlmAdapter, LlmProposal, LlmTurnResult } from "./llm.js";

export interface LlLambConfig {
  apiKey: string;
  baseUrl: string;
  agentId?: string | undefined;
  webhookId?: string | undefined;
}

const StructuredTurnSchema = z.object({
  reply: z.string().min(1).max(1200),
  proposal: z
    .object({
      optionId: z.string().min(1),
      summary: z.string().min(1).max(200),
      newOptionLabel: z.string().trim().min(2).max(80).optional(),
    })
    .nullable(),
});

const DecisionsChoiceResponseSchema = z.object({
  schema_version: z.union([z.literal(1), z.literal(2)]),
  result: z
    .object({
      answers: z.record(
        z.string(),
        z.object({
          type: z.literal("choice"),
          choice: z.string(),
          confidence: z.number().nullable().optional(),
        }),
      ),
      usage: z
        .object({
          input_tokens: z.number(),
          output_tokens: z.number(),
          cost: z.number().nullable().optional(),
        })
        .optional(),
      model: z.string().optional(),
    })
    .nullable()
    .optional(),
});

function buildTurnContext(poll: Poll, messages: ChatMessage[]): string {
  const optionsText = poll.options
    .map((o) => `- "${o.id}": ${o.label} — ${o.description}`)
    .join("\n");
  const history = messages
    .map((m) => `${m.role === "user" ? "Voter" : "Assistant"}: ${m.content}`)
    .join("\n");
  return [
    "You are a neutral, concise poll categorization assistant.",
    `Poll: ${poll.title}`,
    `Prompt: ${poll.prompt}`,
    'Current options (use exact optionId, or "__new__" with newOptionLabel if the voter proposes a distinct new idea):',
    optionsText,
    "Conversation so far:",
    history,
    'Respond ONLY with JSON: {"reply": string, "proposal": {"optionId": string, "summary": string, "newOptionLabel"?: string} | null}',
  ].join("\n");
}

function tryParseStructured(raw: unknown): {
  reply: string;
  proposal: LlmProposal | null;
} {
  if (raw && typeof raw === "object") {
    const parsed = StructuredTurnSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced?.[1]?.trim() ?? trimmed;
    try {
      const parsed = StructuredTurnSchema.safeParse(JSON.parse(candidate));
      if (parsed.success) return parsed.data;
    } catch {
      // Fall back to treating raw text as a conversational reply with no proposal.
    }
    if (trimmed.length > 0) {
      return { reply: trimmed.slice(0, 1200), proposal: null };
    }
  }
  throw new Error("LL-Lamb returned empty or unparseable output");
}

export async function decideCategoryWithLlLamb(input: {
  config: Pick<LlLambConfig, "apiKey" | "baseUrl">;
  poll: Poll;
  voterText: string;
  idempotencyKey?: string;
}): Promise<{ choice: string | null; confidence: number | null }> {
  const criteria: Record<string, string> = {};
  for (const opt of input.poll.options) {
    criteria[opt.id] = `${opt.label}: ${opt.description}`;
  }
  criteria.__new__ =
    "A distinct new proposal that does not match any existing option.";

  const response = await fetch(
    `${input.config.baseUrl.replace(/\/$/, "")}/api/v1/decisions`,
    {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      headers: {
        "X-API-Key": input.config.apiKey,
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey ?? `poll-${randomUUID()}`,
      },
      // Strict schema (additionalProperties: false): omit model & pricing_version for server default.
      body: JSON.stringify({
        state: {
          poll_title: input.poll.title,
          voter_message: input.voterText,
        },
        questions: {
          category: {
            type: "choice",
            instructions:
              "Choose the option that best matches the voter's stated preference, or __new__ if it is a distinct new idea.",
            criteria,
          },
        },
      }),
    },
  );

  if (!response.ok) {
    throw new Error(`LL-Lamb Decisions API error (${response.status})`);
  }

  const parsed = DecisionsChoiceResponseSchema.parse(await response.json());
  const answer = parsed.result?.answers.category;
  return {
    choice: answer?.choice ?? null,
    confidence: answer?.confidence ?? null,
  };
}

export class LlLambLlmAdapter implements LlmAdapter {
  constructor(private readonly config: LlLambConfig) {}

  async categorizeTurn(input: {
    poll: Poll;
    messages: ChatMessage[];
  }): Promise<LlmTurnResult> {
    if (this.config.webhookId) {
      return this.executeWebhook(input.poll, input.messages);
    }
    if (this.config.agentId) {
      return this.executeAgentStream(input.poll, input.messages);
    }
    throw new Error("LlLambLlmAdapter requires agentId or webhookId");
  }

  private async executeWebhook(
    poll: Poll,
    messages: ChatMessage[],
  ): Promise<LlmTurnResult> {
    const url = `${this.config.baseUrl.replace(/\/$/, "")}/api/v1/webhook/execute/${encodeURIComponent(this.config.webhookId!)}`;
    const response = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      headers: {
        "X-API-Key": this.config.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: buildTurnContext(poll, messages) }),
    });
    if (!response.ok) {
      throw new Error(`LL-Lamb webhook error (${response.status})`);
    }
    const body = (await response.json()) as {
      success?: boolean;
      result?: unknown;
      error?: string | null;
    };
    // Webhook Agents can return HTTP 200 with success: false.
    if (body.success === false) {
      throw new Error(body.error ?? "LL-Lamb webhook execution failed");
    }
    const structured = tryParseStructured(body.result);
    return {
      reply: structured.reply,
      proposal: structured.proposal,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        model: "ll-lamb-webhook",
      },
    };
  }

  private async executeAgentStream(
    poll: Poll,
    messages: ChatMessage[],
  ): Promise<LlmTurnResult> {
    const url = `${this.config.baseUrl.replace(/\/$/, "")}/api/v1/agent-api/agents/${encodeURIComponent(this.config.agentId!)}/execute`;
    const latestUser =
      messages.filter((m) => m.role === "user").at(-1)?.content ?? poll.prompt;
    const response = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      headers: {
        "X-API-Key": this.config.apiKey,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      // Strict ApiAgentExecutionRequest (additionalProperties: false).
      body: JSON.stringify({
        prompt: latestUser,
        context: buildTurnContext(poll, messages),
      }),
    });
    if (!response.ok || !response.body) {
      throw new Error(`LL-Lamb stream error (${response.status})`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let textOut = "";
    let terminalSeen = false;
    let model = "ll-lamb-agent";
    let inputTokens = 0;
    let outputTokens = 0;
    let cost = 0;
    let structuredResult: unknown = undefined;
    const attachments: ChatAttachment[] = [];

    const handleBlock = (block: string) => {
      const eventMatch = block.match(/^event:\s*(.+)$/m);
      const dataMatch = block.match(/^data:\s*(.+)$/m);
      if (!eventMatch?.[1] || !dataMatch?.[1]) return;
      const eventName = eventMatch[1].trim();
      const data = JSON.parse(dataMatch[1].trim()) as Record<string, unknown>;

      if (eventName === "info" && typeof data.model === "string") {
        model = data.model;
      } else if (eventName === "output" && typeof data.delta === "string") {
        textOut += data.delta;
      } else if (eventName === "generated_file" && data.file) {
        const f = data.file as {
          file_id?: string;
          name?: string;
          media_type?: string;
        };
        if (f.file_id && f.name && f.media_type) {
          attachments.push({
            fileId: f.file_id,
            name: f.name,
            mediaType: f.media_type,
            url: `/api/media/${encodeURIComponent(f.file_id)}`,
          });
        }
      } else if (eventName === "complete") {
        terminalSeen = true;
        if (data.structured_result_available === true) {
          structuredResult = data.structured_result;
        }
        const u = data.usage as
          { prompt_tokens?: number; completion_tokens?: number } | undefined;
        if (u) {
          inputTokens = u.prompt_tokens ?? 0;
          outputTokens = u.completion_tokens ?? 0;
        }
        if (typeof data.cost === "number") cost = data.cost;
      } else if (
        eventName === "error" ||
        eventName === "unavailable" ||
        eventName === "cancelled" ||
        eventName === "waiting"
      ) {
        terminalSeen = true;
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : `LL-Lamb stream ended with ${eventName}`,
        );
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) handleBlock(block);
    }
    buffer += decoder.decode().replace(/\r\n/g, "\n");
    if (buffer.trim()) handleBlock(buffer);

    if (!terminalSeen) {
      throw new Error("LL-Lamb stream ended without a terminal event");
    }

    const parsed = tryParseStructured(
      structuredResult !== undefined ? structuredResult : textOut,
    );
    return {
      reply: parsed.reply,
      proposal: parsed.proposal,
      attachments: attachments.length > 0 ? attachments : undefined,
      usage: {
        inputTokens,
        outputTokens,
        estimatedCostUsd: Number(cost.toFixed(6)),
        model,
      },
    };
  }
}

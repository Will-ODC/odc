import { z } from "zod";
import type {
  ChatAttachment,
  ChatMessage,
  Poll,
  UsageStats,
} from "./domain.js";
import { LlLambLlmAdapter } from "./ll-lamb.js";

export interface LlmProposal {
  optionId: string;
  summary: string;
  newOptionLabel?: string | undefined;
}

export interface LlmTurnResult {
  reply: string;
  proposal: LlmProposal | null;
  attachments?: ChatAttachment[] | undefined;
  usage: UsageStats;
}

export interface LlmAdapter {
  categorizeTurn(input: {
    poll: Poll;
    messages: ChatMessage[];
  }): Promise<LlmTurnResult>;
}

const LlmJsonSchema = z.object({
  reply: z.string().min(1).max(600),
  proposal: z
    .object({
      optionId: z.string().min(1),
      summary: z.string().min(1).max(200),
      newOptionLabel: z.string().trim().min(2).max(80).optional(),
    })
    .nullable(),
});

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function estimateFlashLiteCost(
  inputTokens: number,
  outputTokens: number,
): number {
  const cost =
    (inputTokens / 1_000_000) * 0.1 + (outputTokens / 1_000_000) * 0.4;
  return Number(cost.toFixed(6));
}

export class MockLlmAdapter implements LlmAdapter {
  async categorizeTurn(input: {
    poll: Poll;
    messages: ChatMessage[];
  }): Promise<LlmTurnResult> {
    const userMessages = input.messages.filter((m) => m.role === "user");
    const combinedText = userMessages
      .map((m) => m.content)
      .join(" ")
      .toLowerCase();
    const tokens = combinedText.split(/[^a-z0-9]+/).filter(Boolean);
    const tokenSet = new Set(tokens);

    let bestOption: Poll["options"][number] | null = null;
    let bestScore = 0;
    let secondBestScore = 0;

    for (const option of input.poll.options) {
      let score = 0;
      for (const kw of option.keywords) {
        if (tokenSet.has(kw)) score += 1;
      }
      if (score > bestScore) {
        secondBestScore = bestScore;
        bestScore = score;
        bestOption = option;
      } else if (score > secondBestScore) {
        secondBestScore = score;
      }
    }

    const inputTokens =
      650 +
      input.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);

    if (bestOption && bestScore > 0 && bestScore > secondBestScore) {
      const instruction =
        input.poll.method === "single"
          ? "Tap it on the card above to vote."
          : "Fill in your answers, then tap Confirm on the card above.";
      const reply = `Got it — it sounds like your priority aligns best with "${bestOption.label}". ${instruction}`;
      const outputTokens = estimateTokens(reply) + 24;
      return {
        reply,
        proposal: {
          optionId: bestOption.id,
          summary: `Matched your response to "${bestOption.label}" (${bestOption.description}).`,
        },
        usage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: estimateFlashLiteCost(inputTokens, outputTokens),
          model: "mock-flash-lite",
        },
      };
    }

    const latestUserText =
      userMessages[userMessages.length - 1]?.content.trim() ?? "";
    const newOptionMatch = latestUserText.match(
      /^(?:add|suggest|propose|new option:?|what about|how about|i(?:'d| would)? (?:want|like|prefer|vote for)|we (?:need|should (?:build|add|fund|create|have|get|install)))\s+(?:a |an |some |to )?(.+)/i,
    );
    if (bestScore === 0 && newOptionMatch?.[1]) {
      const candidate = newOptionMatch[1]
        .replace(/[.!?]+$/, "")
        .trim()
        .slice(0, 60);
      if (candidate.length >= 3) {
        const label = candidate.charAt(0).toUpperCase() + candidate.slice(1);
        const instruction =
          input.poll.method === "single"
            ? "Tap it on the card above to add it and vote."
            : "Add it, fill in your answers, then tap Confirm on the card above.";
        const reply = `That sounds like a new idea not yet on the list: "${label}". ${instruction}`;
        const outputTokens = estimateTokens(reply) + 28;
        return {
          reply,
          proposal: {
            optionId: "__new__",
            newOptionLabel: label,
            summary: `Add "${label}" as a new poll option and count your vote for it.`,
          },
          usage: {
            inputTokens,
            outputTokens,
            estimatedCostUsd: estimateFlashLiteCost(inputTokens, outputTokens),
            model: "mock-flash-lite",
          },
        };
      }
    }

    const reply =
      bestScore > 0 && bestScore === secondBestScore
        ? "You mentioned a couple of priorities — which one matters most to you right now?"
        : `I want to make sure I categorize your view accurately for "${input.poll.title}". Could you share a bit more about what outcome you want most?`;
    const outputTokens = estimateTokens(reply);
    return {
      reply,
      proposal: null,
      usage: {
        inputTokens,
        outputTokens,
        estimatedCostUsd: estimateFlashLiteCost(inputTokens, outputTokens),
        model: "mock-flash-lite",
      },
    };
  }
}

export interface OpenAiCompatibleConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export class OpenAiCompatibleLlmAdapter implements LlmAdapter {
  constructor(private readonly config: OpenAiCompatibleConfig) {}

  async categorizeTurn(input: {
    poll: Poll;
    messages: ChatMessage[];
  }): Promise<LlmTurnResult> {
    const optionLines = input.poll.options
      .map((o) => `- "${o.id}": ${o.label} — ${o.description}`)
      .join("\n");

    const systemPrompt = [
      "You are a neutral, concise poll categorization assistant.",
      `Poll title: ${input.poll.title}`,
      `Poll prompt: ${input.poll.prompt}`,
      "Allowed options (use exact optionId):",
      optionLines,
      "Rules:",
      "- Stay strictly on the poll topic; politely redirect off-topic messages.",
      "- If the user's preference clearly matches one option, set proposal to { optionId, summary } (one short sentence) and ask them to confirm.",
      "- If unclear or ambiguous, set proposal to null and ask one short follow-up question.",
      '- Respond ONLY with valid JSON: {"reply": string, "proposal": {"optionId": string, "summary": string} | null}',
    ].join("\n");

    const response = await fetch(
      `${this.config.baseUrl.replace(/\/$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            ...input.messages.map((m) => ({
              role: m.role,
              content: m.content,
            })),
          ],
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`LLM upstream error (${response.status})`);
    }

    const raw = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = raw.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error("LLM returned empty content");
    }

    const parsed = LlmJsonSchema.parse(JSON.parse(content));
    const inputTokens = raw.usage?.prompt_tokens ?? 0;
    const outputTokens = raw.usage?.completion_tokens ?? 0;

    return {
      reply: parsed.reply,
      proposal: parsed.proposal,
      usage: {
        inputTokens,
        outputTokens,
        estimatedCostUsd: estimateFlashLiteCost(inputTokens, outputTokens),
        model: this.config.model,
      },
    };
  }
}

export function createDefaultLlmAdapter(
  env: NodeJS.ProcessEnv = process.env,
): LlmAdapter {
  const onStepKey = env.ON_STEP_API_KEY?.trim();
  const onStepAgent = env.ON_STEP_AGENT_ID?.trim();
  const onStepWebhook = env.ON_STEP_WEBHOOK_ID?.trim();
  if (onStepKey && (onStepAgent || onStepWebhook)) {
    return new LlLambLlmAdapter({
      apiKey: onStepKey,
      baseUrl: env.ON_STEP_BASE_URL?.trim() || "https://ll.lambapi.com",
      agentId: onStepAgent || undefined,
      webhookId: onStepWebhook || undefined,
    });
  }

  const apiKey = env.POLL_AGENT_API_KEY?.trim();
  if (apiKey) {
    return new OpenAiCompatibleLlmAdapter({
      apiKey,
      baseUrl: env.POLL_AGENT_BASE_URL?.trim() || "https://api.openai.com/v1",
      model: env.POLL_AGENT_MODEL?.trim() || "gpt-4o-mini",
    });
  }
  return new MockLlmAdapter();
}

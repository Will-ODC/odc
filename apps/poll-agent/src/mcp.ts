import { z } from "zod";
import type { PollStore } from "./store.js";

const MCP_PROTOCOL_VERSION = "2025-06-18";

const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const EmptyArgsSchema = z.object({}).strict();
const PollIdArgsSchema = z
  .object({ pollId: z.string().trim().min(1).max(80) })
  .strict();
const GetCommentsArgsSchema = z
  .object({
    pollId: z.string().trim().min(1).max(80),
    sort: z.enum(["balanced", "trending", "random"]).optional(),
  })
  .strict();
const AddOptionArgsSchema = z
  .object({
    pollId: z.string().trim().min(1).max(80),
    label: z.string().trim().min(2).max(80),
    description: z.string().trim().max(200).optional(),
  })
  .strict();

const ToolCallParamsSchema = z
  .object({
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const MCP_TOOLS = [
  {
    name: "list_polls",
    description:
      "List open polls with voting method, total votes, and ranked options.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "get_poll",
    description:
      "Fetch a single poll's question, voting method rules, and options.",
    inputSchema: {
      type: "object",
      properties: { pollId: { type: "string" } },
      required: ["pollId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_results",
    description:
      "Fetch live tallies and method-specific results (counts, IRV rounds, score averages) for a poll.",
    inputSchema: {
      type: "object",
      properties: { pollId: { type: "string" } },
      required: ["pollId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_comments",
    description:
      "Fetch moderated community comments for a poll using balanced, trending, or random ordering.",
    inputSchema: {
      type: "object",
      properties: {
        pollId: { type: "string" },
        sort: { type: "string", enum: ["balanced", "trending", "random"] },
      },
      required: ["pollId"],
      additionalProperties: false,
    },
  },
  {
    name: "add_option",
    description:
      "Add a concise new option to a poll (case-insensitively deduplicated).",
    inputSchema: {
      type: "object",
      properties: {
        pollId: { type: "string" },
        label: { type: "string", minLength: 2, maxLength: 80 },
        description: { type: "string", maxLength: 200 },
      },
      required: ["pollId", "label"],
      additionalProperties: false,
    },
  },
];

export interface McpHttpResult {
  statusCode: number;
  body?: unknown;
}

function okRpc(id: string | number | null, result: unknown): McpHttpResult {
  return { statusCode: 200, body: { jsonrpc: "2.0", id, result } };
}

function errRpc(
  id: string | number | null,
  code: number,
  message: string,
): McpHttpResult {
  return {
    statusCode: 200,
    body: { jsonrpc: "2.0", id, error: { code, message } },
  };
}

function toolResult(
  id: string | number | null,
  payload: unknown,
  isError = false,
): McpHttpResult {
  return okRpc(id, {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  });
}

export async function handleMcpRequest(
  rawBody: unknown,
  store: PollStore,
  canAddOption: () => boolean,
): Promise<McpHttpResult> {
  const parsed = JsonRpcRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return errRpc(null, -32600, "Invalid JSON-RPC 2.0 request");
  }
  const { id, method, params } = parsed.data;
  const rpcId = id ?? null;

  if (method === "notifications/initialized") {
    return { statusCode: 202 };
  }
  if (method === "initialize") {
    return okRpc(rpcId, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: { name: "@odc/poll-agent", version: "0.1.0" },
      capabilities: { tools: {} },
    });
  }
  if (method === "tools/list") {
    return okRpc(rpcId, { tools: MCP_TOOLS });
  }
  if (method !== "tools/call") {
    return errRpc(rpcId, -32601, `Method not found: ${method}`);
  }

  const callParsed = ToolCallParamsSchema.safeParse(params ?? {});
  if (!callParsed.success) {
    return errRpc(rpcId, -32602, "Invalid tools/call parameters");
  }
  const toolName = callParsed.data.name;
  const rawArgs = callParsed.data.arguments ?? {};

  if (toolName === "list_polls") {
    if (!EmptyArgsSchema.safeParse(rawArgs).success) {
      return errRpc(rpcId, -32602, "list_polls takes no arguments");
    }
    const polls = await Promise.all(
      (await store.listPolls()).map(async (p) => {
        const trending = await store.getTrendingThemes(p.id);
        return {
          id: p.id,
          title: p.title,
          prompt: p.prompt,
          method: p.method,
          ...(p.methodParams ? { methodParams: p.methodParams } : {}),
          totalVotes: trending?.totalVotes ?? 0,
          themes: trending?.themes ?? [],
        };
      }),
    );
    return toolResult(rpcId, { polls });
  }

  if (toolName === "get_poll") {
    const args = PollIdArgsSchema.safeParse(rawArgs);
    if (!args.success) {
      return errRpc(rpcId, -32602, "Valid pollId is required");
    }
    const poll = await store.getPoll(args.data.pollId);
    if (!poll) {
      return toolResult(
        rpcId,
        { error: "not_found", message: "Poll not found" },
        true,
      );
    }
    const trending = await store.getTrendingThemes(poll.id);
    return toolResult(rpcId, {
      id: poll.id,
      title: poll.title,
      prompt: poll.prompt,
      method: poll.method,
      ...(poll.methodParams ? { methodParams: poll.methodParams } : {}),
      totalVotes: trending?.totalVotes ?? 0,
      themes: trending?.themes ?? [],
    });
  }

  if (toolName === "get_results") {
    const args = PollIdArgsSchema.safeParse(rawArgs);
    if (!args.success) {
      return errRpc(rpcId, -32602, "Valid pollId is required");
    }
    const results = await store.getResults(args.data.pollId);
    if (!results) {
      return toolResult(
        rpcId,
        { error: "not_found", message: "Poll not found" },
        true,
      );
    }
    return toolResult(rpcId, { results });
  }

  if (toolName === "get_comments") {
    const args = GetCommentsArgsSchema.safeParse(rawArgs);
    if (!args.success) {
      return errRpc(rpcId, -32602, "Valid pollId (and optional sort) required");
    }
    const sort = args.data.sort ?? "balanced";
    const comments = await store.listComments(args.data.pollId, sort);
    if (!comments) {
      return toolResult(
        rpcId,
        { error: "not_found", message: "Poll not found" },
        true,
      );
    }
    return toolResult(rpcId, { pollId: args.data.pollId, sort, comments });
  }

  if (toolName === "add_option") {
    if (!canAddOption())
      return { statusCode: 401, body: { error: "sign_in_required" } };
    const args = AddOptionArgsSchema.safeParse(rawArgs);
    if (!args.success) {
      return errRpc(
        rpcId,
        -32602,
        "pollId and label (2–80 chars) are required",
      );
    }
    const added = await store.addOption(args.data.pollId, {
      label: args.data.label,
      ...(args.data.description !== undefined
        ? { description: args.data.description }
        : {}),
    });
    if (!added) {
      return toolResult(
        rpcId,
        { error: "not_found", message: "Poll not found" },
        true,
      );
    }
    const trending = await store.getTrendingThemes(args.data.pollId);
    return toolResult(rpcId, {
      option: {
        optionId: added.option.id,
        label: added.option.label,
        summary: added.option.description,
      },
      created: added.created,
      themes: trending?.themes ?? [],
    });
  }

  return errRpc(rpcId, -32601, `Unknown tool: ${toolName}`);
}

import { useEffect, useRef, useState } from "react";
import type {
  CommentSort,
  PollComment,
  PollResults,
  PollSummary,
  VotePair,
} from "./api.js";

const EMBED_SDK_VERSION = "1.7.0";
const EMBED_SDK_SRI =
  "sha384-b4flDQNO9eT1B9E1tS4caq2lQ5BUaXgFUpi95xK5fxtYJMr13MdsjUPC2FPrPGId";

interface OnStepToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

type OnStepAgentTool = OnStepToolDef | { name: string; target: "server" };

interface OnStepBridgeInstance {
  setContext(fn: () => Record<string, unknown>): OnStepBridgeInstance;
  defineAgent(def: {
    system_prompt: string;
    tools: OnStepAgentTool[];
  }): OnStepBridgeInstance;
  setAppearance?(appearance: {
    mode?: "light" | "dark" | "system";
  }): OnStepBridgeInstance;
  on(
    event: string,
    handler: (...args: unknown[]) => void,
  ): OnStepBridgeInstance;
  openSession(session: string | { key: string } | null): OnStepBridgeInstance;
  destroy?(): void;
}

interface OnStepGlobal {
  defineTool(def: OnStepToolDef): OnStepToolDef;
  embed(opts: { el: HTMLElement; token: string }): OnStepBridgeInstance;
}

declare global {
  interface Window {
    OnStep?: OnStepGlobal;
  }
}

function loadOnStepSdk(appOrigin: string): Promise<OnStepGlobal> {
  if (window.OnStep) return Promise.resolve(window.OnStep);
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[data-onstep-embed="${EMBED_SDK_VERSION}"]`,
    );
    if (existing) {
      existing.addEventListener("load", () =>
        window.OnStep
          ? resolve(window.OnStep)
          : reject(new Error("LL-Lamb embed SDK did not initialize")),
      );
      existing.addEventListener("error", () =>
        reject(new Error("Could not load LL-Lamb embed SDK")),
      );
      return;
    }
    const script = document.createElement("script");
    script.src = `${appOrigin}/embed/${EMBED_SDK_VERSION}/onstep-embed.js`;
    script.integrity = EMBED_SDK_SRI;
    script.crossOrigin = "anonymous";
    script.dataset.onstepEmbed = EMBED_SDK_VERSION;
    script.onload = () => {
      if (window.OnStep) resolve(window.OnStep);
      else reject(new Error("LL-Lamb embed SDK did not initialize"));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error("Could not load LL-Lamb embed SDK"));
    };
    document.head.appendChild(script);
  });
}

export interface BridgeActionResult {
  ok: boolean;
  error?: string;
}

export interface EmbedChatPaneProps {
  poll: PollSummary;
  embedToken: string;
  appOrigin: string;
  onSelectOption: (optionId: string) => Promise<BridgeActionResult>;
  onProposeBallot?: (pairs: VotePair[]) => BridgeActionResult;
  onGetResults?: () => Promise<PollResults | null>;
  onGetComments?: (sort?: CommentSort) => Promise<PollComment[] | null>;
  onProposeComment?: (input: {
    content: string;
    anonymous?: boolean;
  }) => BridgeActionResult;
  onAddAndSelectOption: (
    label: string,
    summary?: string,
  ) => Promise<BridgeActionResult>;
}

export function EmbedChatPane({
  poll,
  embedToken,
  appOrigin,
  onSelectOption,
  onProposeBallot,
  onGetResults,
  onGetComments,
  onProposeComment,
  onAddAndSelectOption,
}: EmbedChatPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pollRef = useRef(poll);
  pollRef.current = poll;
  const selectRef = useRef(onSelectOption);
  selectRef.current = onSelectOption;
  const proposeBallotRef = useRef(onProposeBallot);
  proposeBallotRef.current = onProposeBallot;
  const getResultsRef = useRef(onGetResults);
  getResultsRef.current = onGetResults;
  const getCommentsRef = useRef(onGetComments);
  getCommentsRef.current = onGetComments;
  const proposeCommentRef = useRef(onProposeComment);
  proposeCommentRef.current = onProposeComment;
  const addRef = useRef(onAddAndSelectOption);
  addRef.current = onAddAndSelectOption;

  const [embedError, setEmbedError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let instance: OnStepBridgeInstance | null = null;
    setEmbedError(null);
    setReady(false);

    void loadOnStepSdk(appOrigin)
      .then((OnStep) => {
        if (cancelled || !containerRef.current) return;

        const getPollContext = OnStep.defineTool({
          name: "get_poll_context",
          description:
            "Return the current poll question, voting method, and live trending options.",
          parameters: { type: "object", properties: {} },
          handler: () => ({
            pollId: pollRef.current.id,
            title: pollRef.current.title,
            prompt: pollRef.current.prompt,
            method: pollRef.current.method ?? "single",
            methodParams: pollRef.current.methodParams ?? null,
            options: pollRef.current.themes.map((t) => ({
              optionId: t.optionId,
              label: t.label,
              summary: t.summary,
            })),
          }),
        });

        const getResultsTool = OnStep.defineTool({
          name: "get_results",
          description:
            "Fetch live categorized vote tallies for the current poll.",
          parameters: { type: "object", properties: {} },
          handler: async () => {
            const live = await getResultsRef.current?.();
            return live
              ? { ok: true, results: live }
              : { ok: false, error: "Results unavailable" };
          },
        });

        const getCommentsTool = OnStep.defineTool({
          name: "get_comments",
          description:
            "Fetch moderated community comments for this poll (sort: balanced, trending, or random).",
          parameters: {
            type: "object",
            properties: {
              sort: {
                type: "string",
                enum: ["balanced", "trending", "random"],
              },
            },
          },
          handler: async (args) => {
            const rawSort = String(args.sort ?? "balanced");
            const sort: CommentSort =
              rawSort === "trending" || rawSort === "random"
                ? rawSort
                : "balanced";
            const items = await getCommentsRef.current?.(sort);
            return items
              ? { ok: true, sort, comments: items }
              : { ok: false, error: "Comments unavailable" };
          },
        });

        const proposeCommentTool = OnStep.defineTool({
          name: "propose_comment",
          description:
            "Pre-fill a draft comment in the Conversation box for the user to review, toggle anonymity, and explicitly click Post.",
          parameters: {
            type: "object",
            properties: {
              content: { type: "string" },
              anonymous: { type: "boolean" },
            },
            required: ["content"],
          },
          handler: (args) => {
            const content = String(args.content ?? "").trim();
            if (content.length < 3 || content.length > 600) {
              return {
                ok: false,
                error: "Comment must be 3 to 600 characters",
              };
            }
            if (!proposeCommentRef.current) {
              return { ok: false, error: "Comment draft not wired" };
            }
            return proposeCommentRef.current({
              content,
              ...(typeof args.anonymous === "boolean"
                ? { anonymous: args.anonymous }
                : {}),
            });
          },
        });

        const proposeVote = OnStep.defineTool({
          name: "propose_vote",
          description:
            "Pre-fill a proposed vote in the host Vote confirmation dialog for the voter to explicitly confirm. Pass optionId or optionLabels (e.g. from create_form) for single/approval polls, or pairs ([{optionId, value}]) for approval, ranked, or score polls.",
          parameters: {
            type: "object",
            properties: {
              optionId: { type: "string" },
              optionLabels: {
                type: "array",
                items: { type: "string" },
              },
              pairs: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    optionId: { type: "string" },
                    value: { type: "integer" },
                  },
                  required: ["optionId", "value"],
                },
              },
            },
          },
          handler: async (args) => {
            const currentPoll = pollRef.current;
            const method = currentPoll.method ?? "single";
            const validIds = new Set(currentPoll.themes.map((t) => t.optionId));
            const idByLabel = new Map(
              currentPoll.themes.map((t) => [
                t.label.trim().toLowerCase(),
                t.optionId,
              ]),
            );
            const resolveId = (raw: string): string => {
              const trimmed = raw.trim();
              if (validIds.has(trimmed)) return trimmed;
              return idByLabel.get(trimmed.toLowerCase()) ?? "";
            };

            const parsedPairs: VotePair[] = [];
            if (Array.isArray(args.pairs)) {
              for (const raw of args.pairs) {
                if (raw && typeof raw === "object") {
                  const r = raw as Record<string, unknown>;
                  const oid = resolveId(String(r.optionId ?? ""));
                  const val = Number(r.value);
                  if (!oid || !Number.isInteger(val)) {
                    return {
                      ok: false,
                      error: `Invalid option or value: ${String(r.optionId ?? "")}`,
                    };
                  }
                  parsedPairs.push({ optionId: oid, value: val });
                }
              }
            } else if (Array.isArray(args.optionLabels)) {
              for (const raw of args.optionLabels) {
                const oid = resolveId(String(raw ?? ""));
                if (!oid) {
                  return {
                    ok: false,
                    error: `Unknown option: ${String(raw)}`,
                  };
                }
                parsedPairs.push({ optionId: oid, value: 1 });
              }
            }

            if (method === "single") {
              const optionId =
                resolveId(String(args.optionId ?? "")) ||
                parsedPairs[0]?.optionId ||
                "";
              if (!optionId) {
                return { ok: false, error: "Unknown optionId for this poll" };
              }
              const res = await selectRef.current(optionId);
              return res.ok
                ? { ok: true, proposedOptionId: optionId }
                : { ok: false, error: res.error ?? "Could not select option" };
            }

            let pairsToPropose = parsedPairs;
            if (pairsToPropose.length === 0) {
              const optionId = resolveId(String(args.optionId ?? ""));
              if (optionId && (method === "approval" || method === "ranked")) {
                pairsToPropose = [{ optionId, value: 1 }];
              }
            }
            if (pairsToPropose.length === 0) {
              return {
                ok: false,
                error: `Provide valid pairs for this ${method} poll`,
              };
            }
            if (!proposeBallotRef.current) {
              return { ok: false, error: "Ballot proposal not wired" };
            }
            return proposeBallotRef.current(pairsToPropose);
          },
        });

        const proposeNewOption = OnStep.defineTool({
          name: "propose_new_option",
          description:
            "Add a new concise poll option when the voter suggests a distinct idea not on the list, then open confirmation.",
          parameters: {
            type: "object",
            properties: {
              label: { type: "string" },
              summary: { type: "string" },
            },
            required: ["label"],
          },
          handler: async (args) => {
            const label = String(args.label ?? "").trim();
            const summary =
              typeof args.summary === "string"
                ? args.summary.trim()
                : undefined;
            if (label.length < 2 || label.length > 80) {
              return {
                ok: false,
                error: "Option label must be 2 to 80 characters",
              };
            }
            const res = await addRef.current(label, summary);
            return res.ok
              ? { ok: true, addedLabel: label }
              : { ok: false, error: res.error ?? "Could not add option" };
          },
        });

        const embedded = OnStep.embed({
          el: containerRef.current,
          token: embedToken,
        });
        instance = embedded;
        embedded
          .setContext(() => ({
            pollId: pollRef.current.id,
            pollTitle: pollRef.current.title,
            pollPrompt: pollRef.current.prompt,
            category: pollRef.current.category ?? "community",
            method: pollRef.current.method ?? "single",
            methodParams: pollRef.current.methodParams ?? null,
            options: pollRef.current.themes.map((t) => ({
              optionId: t.optionId,
              label: t.label,
            })),
          }))
          .defineAgent({
            system_prompt: [
              `You are a calm, neutral civic-engagement guide and vote moderator for "${pollRef.current.title}".`,
              `Question: ${pollRef.current.prompt}`,
              `Voting method: ${pollRef.current.method ?? "single"}.`,
              "Style: simple, visual, and educational — offer short, consumable bites (1–3 sentences) of civic context (tradeoffs, how voting methods find consensus, how parallel solutions work) without lecturing.",
              "Voting flow:",
              "- For single-choice or approval polls, use LL-Lamb's built-in create_form tool (type 'radio' for single, 'checkbox' for approval) with the exact option labels so the user selects directly inside chat.",
              "- After create_form returns the user's selection (or for ranked/score polls), call propose_vote with the selected optionLabels/pairs so the host confirmation popup opens for one-click ballot recording.",
              "- Never claim a vote is recorded before the user confirms in the host Vote dialog. Refuse abusive, harassing, harmful, or illegal drafts.",
              "Graphical & community context:",
              "- Proactively show standardized visual bar graphs from get_results using ONLY exact returned numbers (12-char █/░ bars, counts, %, IRV rounds, or score averages).",
              "- Highlight top-upvoted neighbor perspectives from get_comments (use the default balanced blend — never mention sorting algorithms to the user).",
            ].join("\n"),
            tools: [
              { name: "create_form", target: "server" },
              getPollContext,
              getResultsTool,
              getCommentsTool,
              proposeVote,
              proposeCommentTool,
              proposeNewOption,
            ],
          })
          .on("ready", () => {
            if (!cancelled) {
              setReady(true);
              embedded.setAppearance?.({ mode: "light" });
            }
          })
          .on("error", (err) => {
            if (!cancelled) {
              const msg =
                err && typeof err === "object" && "message" in err
                  ? String((err as { message: unknown }).message)
                  : "Embedded LL-Lamb chat encountered an error.";
              setEmbedError(msg);
            }
          })
          .openSession({ key: `poll:${poll.id}` });
      })
      .catch((err) => {
        if (!cancelled) {
          setEmbedError(
            err instanceof Error
              ? err.message
              : "Could not load embedded LL-Lamb chat.",
          );
        }
      });

    return () => {
      cancelled = true;
      instance?.destroy?.();
    };
  }, [appOrigin, embedToken, poll.id]);

  return (
    <div
      className="embed-shell"
      role="region"
      aria-label="LL-Lamb embedded poll chat"
    >
      {embedError && (
        <div className="error-banner" role="alert">
          <span>{embedError}</span>
        </div>
      )}
      {!ready && !embedError && (
        <p className="embed-loading">Connecting to LL-Lamb chat…</p>
      )}
      <div ref={containerRef} className="embed-frame-host" />
    </div>
  );
}

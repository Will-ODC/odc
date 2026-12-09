import { useEffect, useRef, useState } from "react";
import type { PollSummary } from "./api.js";

const EMBED_SDK_VERSION = "1.7.0";
const EMBED_SDK_SRI =
  "sha384-b4flDQNO9eT1B9E1tS4caq2lQ5BUaXgFUpi95xK5fxtYJMr13MdsjUPC2FPrPGId";

interface OnStepToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

interface OnStepBridgeInstance {
  setContext(fn: () => Record<string, unknown>): OnStepBridgeInstance;
  defineAgent(def: {
    system_prompt: string;
    tools: OnStepToolDef[];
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
  onAddAndSelectOption,
}: EmbedChatPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pollRef = useRef(poll);
  pollRef.current = poll;
  const selectRef = useRef(onSelectOption);
  selectRef.current = onSelectOption;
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
            "Return the current poll question and live trending options.",
          parameters: { type: "object", properties: {} },
          handler: () => ({
            pollId: pollRef.current.id,
            title: pollRef.current.title,
            prompt: pollRef.current.prompt,
            options: pollRef.current.themes.map((t) => ({
              optionId: t.optionId,
              label: t.label,
              summary: t.summary,
            })),
          }),
        });

        const proposeVote = OnStep.defineTool({
          name: "propose_vote",
          description:
            "Propose an existing poll option for the voter to confirm in the host UI.",
          parameters: {
            type: "object",
            properties: {
              optionId: { type: "string" },
            },
            required: ["optionId"],
          },
          handler: async (args) => {
            const optionId = String(args.optionId ?? "").trim();
            if (!optionId) return { ok: false, error: "Missing optionId" };
            const res = await selectRef.current(optionId);
            return res.ok
              ? { ok: true, proposedOptionId: optionId }
              : { ok: false, error: res.error ?? "Could not select option" };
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
            options: pollRef.current.themes.map((t) => ({
              optionId: t.optionId,
              label: t.label,
            })),
          }))
          .defineAgent({
            system_prompt: [
              `You are a neutral, concise poll assistant for "${pollRef.current.title}".`,
              `Question: ${pollRef.current.prompt}`,
              "Help the voter clarify their view, answer brief neutral background questions, and call propose_vote (for an existing option) or propose_new_option (for a distinct new idea) so the voter can confirm their vote in the card below.",
              "You may also generate concise inline visual charts or summaries when helpful.",
            ].join("\n"),
            tools: [getPollContext, proposeVote, proposeNewOption],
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

import { useEffect, useRef, useState } from "react";
import { fetchEmbedToken, type EmbedTokenResponse as Token } from "./api.js";
import { preloadOnStepSdk } from "./EmbedChatPane.js";

const CACHE_KEY = "odc_poll_agent_embed_token_v1";
const REFRESH_BUFFER = 5 * 60_000;
const MAX_RETRIES = 2;
const RECONNECT_ERROR = "Could not reconnect to the AI assistant.";

function fresh(
  token: Token | null,
): token is Token & { appOrigin: string; embedToken: string } {
  if (!token?.enabled || !token.embedToken || !token.appOrigin) return false;
  return (
    !token.expiresAt ||
    Date.parse(token.expiresAt) - Date.now() > REFRESH_BUFFER
  );
}

function cache(token: Token | null) {
  try {
    if (token) sessionStorage.setItem(CACHE_KEY, JSON.stringify(token));
    else sessionStorage.removeItem(CACHE_KEY);
  } catch {
    // Storage is optional.
  }
}

function readCache(): Token | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const token = JSON.parse(raw) as Token;
    if (token.expiresAt && fresh(token)) return token;
    cache(null);
  } catch {
    // Ignore unreadable entries.
  }
  return null;
}

export function useEmbedToken() {
  const [embedInfo, setInfo] = useState(readCache);
  const [embedEnabled, setEmbedEnabled] = useState(() => fresh(embedInfo));
  const [embedAuthError, setError] = useState<string | null>(null);
  const attempt = useRef(0);

  // Keep one set of callbacks per mount. SDK events can arrive between renders.
  const [actions] = useState(() => {
    let current = embedInfo;
    let pending: Promise<void> | null = null;
    let refreshing = false;
    let retries = 0;
    let failed: string | null = null;

    function update(token: Token | null) {
      current = token;
      setInfo(token);
      if (token !== null) setEmbedEnabled(fresh(token));
    }

    async function ensureEmbedToken({ forceRefresh = false } = {}) {
      if (forceRefresh) {
        cache(null);
        update(null);
        refreshing = true;
      } else {
        if (retries >= MAX_RETRIES) return;
        const token = fresh(current) ? current : readCache();
        if (token?.appOrigin) {
          preloadOnStepSdk(token.appOrigin);
          if (token !== current) update(token);
          return;
        }
        if (pending) return pending;
      }
      // A forced refresh supersedes any older request.
      const id = ++attempt.current;
      pending = fetchEmbedToken(forceRefresh ? { refresh: true } : undefined)
        .then((token) => {
          if (id !== attempt.current) return;
          update(token);
          if (fresh(token)) {
            failed = null;
            cache(token);
            preloadOnStepSdk(token.appOrigin);
          }
        })
        .catch(() => {
          if (id !== attempt.current) return;
          update(forceRefresh ? null : { enabled: false });
          if (forceRefresh) setError(RECONNECT_ERROR);
        })
        .finally(() => {
          if (id !== attempt.current) return;
          pending = null;
          refreshing = false;
        });
      return pending;
    }

    function active(token: string) {
      return !refreshing && token !== failed && token === current?.embedToken;
    }

    function retryEmbed() {
      retries = 0;
      failed = null;
      setError(null);
      void ensureEmbedToken({ forceRefresh: true });
    }

    function handleEmbedReady(token: string) {
      if (!active(token)) return;
      retries = 0;
      setError(null);
    }

    function handleEmbedAuthError(token: string) {
      if (!active(token)) return;
      failed = token;
      if (retries < MAX_RETRIES) {
        retries++;
        setError(null);
        void ensureEmbedToken({ forceRefresh: true });
      } else {
        cache(null);
        update(null);
        setError(RECONNECT_ERROR);
      }
    }

    return {
      ensureEmbedToken,
      retryEmbed,
      handleEmbedReady,
      handleEmbedAuthError,
    };
  });

  useEffect(() => {
    if (embedInfo?.enabled && embedInfo.appOrigin) {
      preloadOnStepSdk(embedInfo.appOrigin);
    }
  }, [embedInfo?.enabled, embedInfo?.appOrigin]);

  const embedReady = fresh(embedInfo);
  return {
    ...actions,
    embedAttempt: attempt.current,
    embedInfo,
    embedAuthError,
    embedEnabled,
    embedReady,
    showBuiltinChat: !embedAuthError && embedInfo !== null && !embedReady,
  };
}

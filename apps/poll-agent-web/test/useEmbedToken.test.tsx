import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fetchEmbedToken } from "../src/api.js";
import { useEmbedToken } from "../src/useEmbedToken.js";

vi.mock("../src/api.js", () => ({ fetchEmbedToken: vi.fn() }));
vi.mock("../src/EmbedChatPane.js", () => ({ preloadOnStepSdk: vi.fn() }));

const key = "odc_poll_agent_embed_token_v1";
const fetchToken = vi.mocked(fetchEmbedToken);
function token(embedToken: string, minutes = 60) {
  const expiresAt = new Date(Date.now() + minutes * 60_000).toISOString();
  return { enabled: true, embedToken, appOrigin: "https://ai.test", expiresAt };
}

afterEach(() => {
  cleanup();
  sessionStorage.removeItem(key);
  fetchToken.mockReset();
});

function setup(minutes = 60) {
  sessionStorage.setItem(key, JSON.stringify(token("0", minutes)));
  let count = 0;
  fetchToken.mockImplementation(async () => token(String(++count)));
  const { result } = renderHook(useEmbedToken);
  const fail = (id: string) =>
    act(async () => result.current.handleEmbedAuthError(id));
  return { result, fail };
}

it("reuses fresh cache until forced to replace it", async () => {
  const { result } = setup();
  const { ensureEmbedToken, embedInfo } = result.current;
  expect(embedInfo?.embedToken).toBe("0");
  await act(() => ensureEmbedToken());
  expect(fetchToken).not.toHaveBeenCalled();
  await act(() => ensureEmbedToken({ forceRefresh: true }));
  expect(fetchToken).toHaveBeenCalledWith({ refresh: true });
  expect(result.current.embedInfo?.embedToken).toBe("1");
  expect(sessionStorage.getItem(key)).toBe(
    JSON.stringify(result.current.embedInfo),
  );
});

it.each([-1, 5])("evicts cached tokens with %i minutes left", (minutes) => {
  expect(setup(minutes).result.current.embedInfo).toBeNull();
  expect(sessionStorage.getItem(key)).toBeNull();
});

it("deduplicates pending requests and ignores superseded results", async () => {
  const { result } = setup(-1);
  const { ensureEmbedToken } = result.current;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  fetchToken.mockImplementationOnce(async () => {
    await pending;
    return token("late");
  });
  const requests = [ensureEmbedToken(), ensureEmbedToken()];
  expect(fetchToken).toHaveBeenCalledTimes(1);
  await act(() => ensureEmbedToken({ forceRefresh: true }));
  finish();
  await Promise.all(requests);
  expect(result.current.embedInfo?.embedToken).toBe("1");
});

it("resets retries when the current token becomes ready", async () => {
  const { result, fail } = setup();
  await fail("0");
  await fail("1");
  act(() => result.current.handleEmbedReady("2"));
  await fail("2");
  await fail("3");
  expect(result.current.embedInfo?.embedToken).toBe("4");
});

it("caps automatic retries at two until a manual retry", async () => {
  const { result, fail } = setup();
  await fail("0");
  await fail("1");
  act(() => result.current.handleEmbedReady("1"));
  await fail("2");
  await act(() => result.current.ensureEmbedToken());
  expect(fetchToken).toHaveBeenCalledTimes(2);
  expect(fetchToken).toHaveBeenLastCalledWith({ refresh: true });
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(result.current.embedAuthError).toBeTruthy();
  await act(async () => result.current.retryEmbed());
  expect(result.current.embedAuthError).toBeNull();
  await fail("3");
  await fail("4");
  expect(result.current.embedInfo?.embedToken).toBe("5");
});

it("uses built-in chat for initial failure and an alert for refresh failure", async () => {
  const { result } = setup(-1);
  fetchToken.mockRejectedValue(new Error("offline"));
  await act(() => result.current.ensureEmbedToken());
  expect(result.current.showBuiltinChat).toBe(true);
  await act(() => result.current.ensureEmbedToken({ forceRefresh: true }));
  expect(result.current.showBuiltinChat).toBe(false);
  expect(result.current.embedAuthError).toBe(
    "Could not reconnect to the AI assistant.",
  );
});

export interface ConnectConfig {
  bearer: string;
  refSecret: string;
  callbackUrl: string;
}

export function connectConfig(
  env: NodeJS.ProcessEnv,
): ConnectConfig | undefined {
  const bearer = env.PULSE_CONNECT_POLL_AGENT_SECRET?.trim();
  const refSecret = env.PULSE_CONNECT_REF_SECRET?.trim();
  const callbackUrl = env.POLL_AGENT_CALLBACK_URL?.trim();
  if (!bearer || !refSecret || !callbackUrl) return undefined;
  if (bearer === refSecret)
    throw new Error("Use separate Pulse connect secrets");
  const url = URL.canParse(callbackUrl) ? new URL(callbackUrl) : undefined;
  if (
    !url ||
    !/^https?:\/\//.test(callbackUrl) ||
    /[\s\\]/.test(callbackUrl) ||
    url.username ||
    url.password ||
    /[?#]/.test(callbackUrl)
  )
    throw new Error(
      "POLL_AGENT_CALLBACK_URL must be an HTTP(S) URL without credentials, query or fragment",
    );
  return { bearer, refSecret, callbackUrl };
}

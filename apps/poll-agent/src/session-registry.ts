import type { PollSession } from "./domain.js";

/** Keeps live session objects in process memory for a single store instance. */
export class SessionRegistry {
  private readonly sessions = new Map<string, PollSession>();

  register(session: PollSession): PollSession {
    this.sessions.set(session.id, session);
    return session;
  }

  get(sessionId: string): PollSession | undefined {
    return this.sessions.get(sessionId);
  }

  require(sessionId: string): PollSession {
    const session = this.get(sessionId);
    if (!session) throw new Error("Session not found");
    return session;
  }
}

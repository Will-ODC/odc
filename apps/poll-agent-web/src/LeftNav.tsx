import type { PollSummary } from "./api.js";

interface LeftNavProps {
  polls: PollSummary[];
  activePollId: string | null;
  showHome: boolean;
  savingVote: boolean;
  onHome: () => void;
  onPoll: (id: string) => void;
}

export function LeftNav({
  polls,
  activePollId,
  showHome,
  savingVote,
  onHome,
  onPoll,
}: LeftNavProps) {
  return (
    <nav className="left-nav" aria-label="Primary navigation">
      <button
        type="button"
        aria-current={showHome ? "page" : undefined}
        disabled={savingVote}
        onClick={onHome}
      >
        Home
      </button>
      {activePollId && (
        <button
          type="button"
          aria-current={!showHome ? "page" : undefined}
          disabled={savingVote}
          onClick={() => onPoll(activePollId)}
        >
          Current poll
        </button>
      )}
      <h2>Polls</h2>
      <ul>
        {polls.map(({ id, title }) => (
          <li key={id}>
            <button
              type="button"
              title={title}
              aria-current={
                !showHome && id === activePollId ? "true" : undefined
              }
              disabled={savingVote}
              onClick={() => onPoll(id)}
            >
              {title}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

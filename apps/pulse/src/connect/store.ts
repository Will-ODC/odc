export interface Binding {
  codeHash: Buffer;
  app: string;
  stateHash: Buffer;
}

export interface Grant {
  voterId: string;
  generation: number;
}

export type ConnectCode = Binding &
  Grant & { createdAt: Date; expiresAt: Date };

export interface ConnectStore {
  mint(code: ConnectCode): Promise<void>;
  consume(binding: Binding, now: Date): Promise<Grant | undefined>;
}

export class InMemoryConnectStore implements ConnectStore {
  readonly #codes = new Map<string, ConnectCode>();

  async mint(code: ConnectCode) {
    for (const [key, row] of this.#codes)
      if (row.expiresAt <= code.createdAt) this.#codes.delete(key);
    const key = code.codeHash.toString("hex");
    if (this.#codes.has(key)) throw new Error("Duplicate connect code");
    this.#codes.set(key, code);
  }

  async consume(binding: Binding, now: Date) {
    const key = binding.codeHash.toString("hex");
    const row = this.#codes.get(key);
    if (
      !row ||
      row.app !== binding.app ||
      !row.stateHash.equals(binding.stateHash) ||
      row.expiresAt <= now
    )
      return undefined;
    this.#codes.delete(key);
    return { voterId: row.voterId, generation: row.generation };
  }
}

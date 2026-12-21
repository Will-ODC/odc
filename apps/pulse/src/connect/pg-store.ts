import type { Pool } from "pg";
import { checkedSessionGeneration } from "../identity/store.js";
import type { Binding, ConnectCode, ConnectStore } from "./store.js";

export class PostgresConnectStore implements ConnectStore {
  readonly #pool: Pool;
  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async mint(code: ConnectCode) {
    await this.#pool.query(
      `with expired as (delete from connect_code where expires_at <= $6)
       insert into connect_code
       (code_hash, app, voter_id, state_hash, session_generation, created_at, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        code.codeHash,
        code.app,
        code.voterId,
        code.stateHash,
        code.generation,
        code.createdAt,
        code.expiresAt,
      ],
    );
  }

  async consume(binding: Binding, now: Date) {
    const { rows } = await this.#pool.query<{
      voter_id: string;
      session_generation: string;
    }>(
      `delete from connect_code
       where code_hash = $1 and app = $2 and state_hash = $3 and expires_at > $4
       returning voter_id, session_generation`,
      [binding.codeHash, binding.app, binding.stateHash, now],
    );
    const row = rows[0];
    return (
      row && {
        voterId: row.voter_id,
        generation: checkedSessionGeneration(Number(row.session_generation)),
      }
    );
  }
}

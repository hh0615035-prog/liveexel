import pg from 'pg';
import type { SqlQuery } from './sql.js';

/** Runs parameterized statements. Rows come back unvalidated: parse them before use. */
export interface Queryable {
  query(statement: SqlQuery): Promise<readonly unknown[]>;
}

export interface TransactionOptions {
  /** A read-only snapshot (REPEATABLE READ): every statement sees the same data. */
  readonly readOnly?: boolean;
}

/** A connection pool. */
export interface Database extends Queryable {
  /** Runs `work` in one transaction: committed if it resolves, rolled back if it throws. */
  transaction<T>(work: (tx: Queryable) => Promise<T>, options?: TransactionOptions): Promise<T>;
  /** Closes every connection. */
  close(): Promise<void>;
}

export interface DatabaseOptions {
  /** PostgreSQL connection URL (DATABASE_URL). Holds a password: never log it. */
  readonly url: string;
  /** Called when an idle connection fails (e.g. the server restarted). Never includes the URL. */
  readonly onIdleError?: (error: Error) => void;
}

const run = async (client: pg.ClientBase | pg.Pool, statement: SqlQuery) => {
  const result = await client.query<Record<string, unknown>>(statement.text, [...statement.values]);
  return result.rows;
};

/** Opens a connection pool. */
export const createDatabase = ({ url, onIdleError }: DatabaseOptions): Database => {
  const pool = new pg.Pool({ connectionString: url });
  pool.on('error', (error) => onIdleError?.(error));

  return {
    query: (statement) => run(pool, statement),

    transaction: async (work, options = {}) => {
      const client = await pool.connect();
      // A connection whose rollback failed is in an unknown state: destroy it, never reuse it.
      let broken = false;
      try {
        await client.query(
          options.readOnly === true ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN',
        );
        const result = await work({ query: (statement) => run(client, statement) });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {
          broken = true;
        });
        throw error;
      } finally {
        client.release(broken);
      }
    },

    close: () => pool.end(),
  };
};

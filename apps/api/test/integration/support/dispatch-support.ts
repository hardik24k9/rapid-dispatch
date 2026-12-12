import pg from 'pg';

import { getTestDatabaseUrl } from './test-database.js';

/** Great-circle distance in metres (Haversine), computed independently of the SQL version. */
export function haversineMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.latitude)) * Math.cos(toRadians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** An open transaction on its own connection that holds row locks until released. */
export interface HeldLock {
  /** Ends the transaction with ROLLBACK, leaving the row as it was. */
  rollback(): Promise<void>;
  /** Runs more statements in the holding transaction, then COMMITs. */
  commitAfter(statements: readonly { sql: string; values: unknown[] }[]): Promise<void>;
  /** Runs more statements in the holding transaction and keeps it open (uncommitted). */
  execute(statements: readonly { sql: string; values: unknown[] }[]): Promise<void>;
  /** COMMITs the holding transaction. */
  commit(): Promise<void>;
}

/**
 * Locks one ambulance row with SELECT ... FOR UPDATE in a separate transaction, the way a
 * concurrent dispatcher request would while it is part-way through an assignment.
 */
export async function holdAmbulanceLock(ambulanceId: string): Promise<HeldLock> {
  return holdRowLock('SELECT id FROM ambulance WHERE id = $1 FOR UPDATE', ambulanceId);
}

export async function holdBookingLock(bookingId: string): Promise<HeldLock> {
  return holdRowLock('SELECT id FROM booking WHERE id = $1 FOR UPDATE', bookingId);
}

async function holdRowLock(sql: string, id: string): Promise<HeldLock> {
  const client = new pg.Client({ connectionString: getTestDatabaseUrl() });
  await client.connect();
  await client.query('BEGIN');
  const { rowCount } = await client.query(sql, [id]);
  if (rowCount !== 1) {
    await client.query('ROLLBACK');
    await client.end();
    throw new Error('Row to lock was not found.');
  }
  let finished = false;
  const finish = async (statement: 'ROLLBACK' | 'COMMIT'): Promise<void> => {
    if (finished) {
      return;
    }
    finished = true;
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  return {
    rollback: () => finish('ROLLBACK'),
    commitAfter: async (statements) => {
      for (const { sql: text, values } of statements) {
        await client.query(text, values);
      }
      await finish('COMMIT');
    },
    execute: async (statements) => {
      for (const { sql: text, values } of statements) {
        await client.query(text, values);
      }
    },
    commit: () => finish('COMMIT'),
  };
}

export interface DispatchStateProblems {
  ambulancesWithSeveralActiveBookings: string[];
  busyWithoutActiveBooking: string[];
  availableWithActiveBooking: string[];
  bookingsWithInconsistentHistory: string[];
}

/**
 * Checks the cross-table rules the database cannot enforce on its own:
 *  - no ambulance has more than one active booking;
 *  - BUSY ambulances are exactly those with an active booking;
 *  - every booking's history is one unbroken chain from NULL -> REQUESTED to its current status,
 *    with ASSIGNED recorded once at most.
 */
export async function findDispatchStateProblems(pool: pg.Pool): Promise<DispatchStateProblems> {
  const active = `('ASSIGNED', 'EN_ROUTE', 'AT_PICKUP', 'TO_HOSPITAL')`;
  const several = await pool.query<{ id: string }>(
    `SELECT ambulance_id AS id FROM booking WHERE status IN ${active} GROUP BY ambulance_id HAVING count(*) > 1`,
  );
  const busyWithout = await pool.query<{ id: string }>(
    `SELECT a.id FROM ambulance a
      WHERE a.status = 'BUSY'
        AND NOT EXISTS (SELECT 1 FROM booking b WHERE b.ambulance_id = a.id AND b.status IN ${active})`,
  );
  const availableWith = await pool.query<{ id: string }>(
    `SELECT a.id FROM ambulance a
      WHERE a.status = 'AVAILABLE'
        AND EXISTS (SELECT 1 FROM booking b WHERE b.ambulance_id = a.id AND b.status IN ${active})`,
  );
  const history = await pool.query<{
    booking_id: string;
    status: string;
    chain: (string | null)[][];
  }>(
    `SELECT b.id AS booking_id, b.status,
            coalesce(json_agg(json_build_array(h.from_status, h.to_status) ORDER BY h.changed_at, h.to_status)
                     FILTER (WHERE h.id IS NOT NULL), '[]') AS chain
       FROM booking b
       LEFT JOIN booking_status_history h ON h.booking_id = b.id
      GROUP BY b.id, b.status`,
  );
  const inconsistent = history.rows
    .filter(({ status, chain }) => {
      if (chain.length === 0 || chain[0]?.[0] !== null || chain[0][1] !== 'REQUESTED') {
        return true;
      }
      for (let index = 1; index < chain.length; index += 1) {
        if (chain[index]?.[0] !== chain[index - 1]?.[1]) {
          return true;
        }
      }
      const assignedEntries = chain.filter((entry) => entry[1] === 'ASSIGNED').length;
      return assignedEntries > 1 || chain[chain.length - 1]?.[1] !== status;
    })
    .map((row) => row.booking_id);

  return {
    ambulancesWithSeveralActiveBookings: several.rows.map((row) => row.id),
    busyWithoutActiveBooking: busyWithout.rows.map((row) => row.id),
    availableWithActiveBooking: availableWith.rows.map((row) => row.id),
    bookingsWithInconsistentHistory: inconsistent,
  };
}

export const NO_PROBLEMS: DispatchStateProblems = {
  ambulancesWithSeveralActiveBookings: [],
  busyWithoutActiveBooking: [],
  availableWithActiveBooking: [],
  bookingsWithInconsistentHistory: [],
};

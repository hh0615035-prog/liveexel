import { Role, UserId, Workbook, WorkspaceId } from '@livetables/contracts';
import type { Actor } from './actor.js';
import type { Database } from './db/database.js';
import { sql } from './db/sql.js';
import { createWorkbookRepository } from './repositories/workbooks.js';
import sample from './seed/sample-workbook.json' with { type: 'json' };

/**
 * The IDs the development login (POST /auth/dev-login) derives from the seed users' email
 * addresses, so signing in as alice@example.com opens her seeded workspace. A test in apps/api
 * keeps them equal.
 */
const ALICE = UserId.parse('dev_ff8d9819fc0e12bf0d24892e45987e249a28dce8');
const BOB = UserId.parse('dev_5ff860bf1190596c7188ab851db691f0f3169c45');

/** The seed users' IDs before that. No login produced them, so nobody could sign in as them. */
const FORMER_SEED_USER_IDS = ['seed-user-alice', 'seed-user-bob'] as const;

/**
 * Development data: two users, each the admin of their own workspace, and one sample workbook
 * (two linked tables, Prices and Order) in the first workspace. The second user cannot see it,
 * which makes access checks easy to try by hand. For local development only: no passwords.
 */
export const SEED = {
  users: [
    { id: ALICE, email: 'alice@example.com', displayName: 'Alice' },
    { id: BOB, email: 'bob@example.com', displayName: 'Bob' },
  ],
  workspaces: [
    { id: WorkspaceId.parse('seed-workspace-alice'), name: 'Alice’s workspace' },
    { id: WorkspaceId.parse('seed-workspace-bob'), name: 'Bob’s workspace' },
  ],
  members: [
    {
      workspaceId: WorkspaceId.parse('seed-workspace-alice'),
      userId: ALICE,
      role: Role.parse('admin'),
    },
    {
      workspaceId: WorkspaceId.parse('seed-workspace-bob'),
      userId: BOB,
      role: Role.parse('admin'),
    },
  ],
} as const;

/** The first seed user, acting in their own workspace. */
export const SEED_ACTOR: Actor = {
  userId: SEED.users[0].id,
  workspaceId: SEED.workspaces[0].id,
  role: 'admin',
};

/** The sample workbook (the web app's development sample), placed in the first workspace. */
export const SEED_WORKBOOK: Workbook = Workbook.parse({
  ...sample,
  workspaceId: SEED.workspaces[0].id,
});

export interface SeedResult {
  /** Rows inserted now; 0 for rows that were there already. */
  readonly users: number;
  readonly workspaces: number;
  readonly members: number;
  /** Whether the sample workbook was created now (false: it existed already). */
  readonly workbookCreated: boolean;
}

/**
 * Inserts the seed data. Safe to run again: rows that exist already are left as they are. In a
 * database seeded before, the users of FORMER_SEED_USER_IDS (and their memberships) are replaced;
 * their workspaces and the sample workbook stay.
 */
export const seedDatabase = async (db: Database): Promise<SeedResult> => {
  const counts = await db.transaction(async (tx) => {
    // They hold the seed users' email addresses, which are unique.
    for (const id of FORMER_SEED_USER_IDS) await tx.query(sql`DELETE FROM users WHERE id = ${id}`);
    let users = 0;
    for (const user of SEED.users) {
      const rows = await tx.query(sql`
        INSERT INTO users (id, email, display_name)
        VALUES (${user.id}, ${user.email}, ${user.displayName})
        ON CONFLICT DO NOTHING
        RETURNING id`);
      users += rows.length;
    }
    let workspaces = 0;
    for (const workspace of SEED.workspaces) {
      const rows = await tx.query(sql`
        INSERT INTO workspaces (id, name) VALUES (${workspace.id}, ${workspace.name})
        ON CONFLICT DO NOTHING
        RETURNING id`);
      workspaces += rows.length;
    }
    let members = 0;
    for (const member of SEED.members) {
      const rows = await tx.query(sql`
        INSERT INTO members (workspace_id, user_id, role)
        VALUES (${member.workspaceId}, ${member.userId}, ${member.role})
        ON CONFLICT DO NOTHING
        RETURNING user_id`);
      members += rows.length;
    }
    return { users, workspaces, members };
  });

  const created = await createWorkbookRepository(db).createWorkbook(SEED_ACTOR, SEED_WORKBOOK);
  if (created.status === 'forbidden') {
    throw new Error('Seed user is not an admin of the seed workspace');
  }
  return { ...counts, workbookCreated: created.status === 'created' };
};

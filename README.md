# Live Tables

Spreadsheet tables on a 2D canvas whose cells can be live: a cell can hold a small node graph
(a schema) that computes its value from other cells or from outside data.

This is a pnpm monorepo:

| Folder                 | What it is                                                     |
| ---------------------- | -------------------------------------------------------------- |
| `packages/contracts`   | Shared zod schemas and types                                   |
| `packages/engine`      | Pure graph and evaluation logic                                |
| `packages/logger`      | Server-side logger that redacts secrets                        |
| `packages/server-core` | PostgreSQL access: migrations, repositories, seed data         |
| `apps/web`             | The browser app (React + Vite)                                 |
| `apps/api`             | The HTTP API (Hono)                                            |
| `apps/worker`          | Background jobs                                                |

Rules for contributors (human or AI) are in [AGENTS.md](AGENTS.md). Its Commands section
lists every script.

## First run

You need:

- Node.js 24 or newer (the exact version is in `.nvmrc`)
- pnpm 11 (`corepack enable` sets up the version pinned in `package.json`)
- Docker with Docker Compose, for the local PostgreSQL database

Then, from the repository root:

1. Install the dependencies (this also installs the git pre-commit hook):

   ```sh
   pnpm install
   ```

2. Create your local settings file. `.env` is git-ignored: never commit it.

   ```sh
   cp .env.example .env
   ```

   The values in `.env.example` work for local development as they are. `DATABASE_URL`
   matches the database that `docker-compose.yml` starts.

3. Start PostgreSQL and wait until it reports `healthy`:

   ```sh
   docker compose up -d
   docker compose ps
   ```

4. Create the tables, then add the development data (users Alice and Bob, each with their own
   workspace, and a sample workbook with two linked tables in Alice's workspace):

   ```sh
   pnpm db:migrate
   pnpm db:seed
   ```

   Both are safe to run again.

5. Start the web app at http://localhost:5173:

   ```sh
   pnpm --filter @livetables/web dev
   ```

   The web app does not talk to the server yet: it keeps the workbook in the browser.

## Checks

```sh
pnpm run ci
```

This runs the same steps as CI: the secret scan, typecheck, lint, tests and the dependency
audit. The database tests in `packages/server-core` run only when `TEST_DATABASE_URL` points
at a separate database whose name ends in `_test`, because they wipe it:

```sh
docker compose exec postgres createdb -U livetables livetables_test
TEST_DATABASE_URL=postgres://livetables:livetables@localhost:5432/livetables_test pnpm test
```

(In PowerShell: `$env:TEST_DATABASE_URL='postgres://livetables:livetables@localhost:5432/livetables_test'; pnpm test`.)

## Stopping and resetting the database

```sh
docker compose down      # stop; the data stays in the postgres-data volume
docker compose down -v   # stop and delete all data
```

After `down -v`, run steps 3 and 4 again.

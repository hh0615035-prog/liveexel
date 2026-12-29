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

   The values in `.env.example` work for local development as they are, except
   `SESSION_SECRET`, which you generate once (at least 32 random characters):

   ```sh
   node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

   `DATABASE_URL` matches the database that `docker-compose.yml` starts. `NODE_ENV=development`
   turns on the development login, so the `OIDC_*` variables can stay empty locally.

3. Start PostgreSQL and wait until it reports `healthy`:

   ```sh
   docker compose up -d
   docker compose ps
   ```

4. Create the tables, then add the development data (users Alice and Bob, each with their own
   workspace, and a sample workbook with two linked tables in Alice's workspace; the
   development login opens them as `alice@example.com` and `bob@example.com`):

   ```sh
   pnpm db:migrate
   pnpm db:seed
   ```

   Both are safe to run again.

5. Start the web app at http://localhost:5173:

   ```sh
   pnpm --filter @livetables/web dev
   ```

   It opens a sample workbook that lives in the open page only: nothing is saved, and a reload
   starts over. Saving and sign-in need `VITE_PUBLIC_API_URL` (see "Signing in" below). Use
   `localhost`, not `127.0.0.1`. The site pages are at `/home/`, `/terms/` and `/privacy/`.

## Signing in

The API (`apps/api`) signs users in with single sign-on: OpenID Connect, authorization code
flow with PKCE, against the identity provider set in `OIDC_ISSUER`, `OIDC_CLIENT_ID`,
`OIDC_CLIENT_SECRET` and `OIDC_REDIRECT_URI`. Two-factor authentication is configured at the
provider. On the first login the API creates the user and a personal workspace where they are
admin.

- `GET /auth/login` starts single sign-on; the provider returns to `GET /auth/callback`.
- `POST /auth/dev-login` with `{"email": "..."}` signs in without a provider. It exists only when
  `NODE_ENV=development`; never run a reachable server that way.
- `GET /auth/session` shows who is signed in and returns the CSRF token. Every state-changing
  request must send it in the `X-CSRF-Token` header. `POST /auth/logout` signs out.
- `GET /members` lists the workspace members. Admins can change roles
  (`PUT /members/:userId/role`) and block or unblock members (`POST /members/:userId/block`,
  `/unblock`); these need an `Idempotency-Key` header.

Sessions are stored in PostgreSQL (`sessions` table, only a keyed hash of the token) and sent as
an HttpOnly, Secure, SameSite=Lax cookie. Every request checks the session, the member's
current role and whether they are blocked. Logins, logouts, role changes and blocks are written
to `security_log`. The API has no HTTP server entry point yet, so it is exercised by its tests.

### In the web app

The web app signs in through the API when `VITE_PUBLIC_API_URL` is set (in `apps/web/.env`
or the shell, not the root `.env`, for example `VITE_PUBLIC_API_URL=http://localhost:8787`).
It then asks the API for the session at start and shows the login page without one: a
"Sign in with single sign-on" link and, in development builds only, the development login
form. The top bar shows the user, their role and workspace; "Sign out" is in the main menu.
The API must be on the same site as the app (for example both on `localhost`, or
`app.example.com` and `api.example.com`) and list the app's origin in `CORS_ALLOWED_ORIGINS`.
Without `VITE_PUBLIC_API_URL` the app runs without sign-in, as before.

## Checks

```sh
pnpm run ci
```

This runs the same steps as CI: the secret scan, typecheck, lint, tests, the browser smoke tests
and the dependency audit. The database tests in `packages/server-core`, `apps/api` and
`apps/worker` run only when `TEST_DATABASE_URL` points at a separate database whose name ends in
`_test`, because the server-core tests wipe it:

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

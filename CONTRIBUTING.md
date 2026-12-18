# Contributing to Postroom

Thanks for helping. Postroom grows best through small, focused improvements: a new source, a new platform, a better
template, a sharper prompt, a clearer screen. This guide gets you from clone to pull request.

## Ways to help

- **Try it and tell us what broke.** A clear bug report with steps is gold. Use the bug report template.
- **Pick something from [ROADMAP.md](ROADMAP.md)** or an issue labelled `good first issue` or `help wanted`.
- **Improve the docs.** If a setup step confused you, it will confuse the next person too.
- **Share a template or prompt** that made your posts better.

For anything bigger than a bug fix, open an issue first so we can agree on the shape before you spend a weekend on it.

## Set up

You need Node 22, pnpm 10 and either Postgres 16 binaries (for `scripts/dev-db.sh`) or a Postgres you can point
`TEST_DATABASE_URL` at.

```bash
pnpm install
scripts/dev-db.sh                    # starts Postgres on port 54329 and creates the databases
pnpm --filter @postroom/server dev   # API, jobs and bot, with DRY_RUN on
pnpm --filter @postroom/web dev      # http://localhost:5173 (add ?demo=1 to use sample data, no server needed)
```

Copy `.env.example` to `.env` for the server. You can develop most of the pipeline without any real keys: the tests use
a fake provider and never touch the network.

## Before you open a pull request

Run the same checks as CI:

```bash
pnpm --filter @postroom/server exec tsc --noEmit
pnpm --filter @postroom/server test
pnpm --filter @postroom/web typecheck
pnpm --filter @postroom/web test
```

Then check that:

- Every behaviour change has a test. Adapters and publishers take an injectable `fetch`, so record a response instead
  of calling the real service.
- Dry run still sends nothing, and nothing can publish without an approval.
- Times go through the app time zone helpers (`server/src/lib/tz.ts`, `web/src/lib/format.ts`), never a fixed offset.
- No secrets, personal handles, real hostnames or email addresses are in code, tests, fixtures or screenshots.
- Database changes come with a migration made by `pnpm --filter @postroom/server db:generate`.
- UI text is plain, friendly and in sentence case.

## Pull requests

- Keep one change per pull request. Small ones get reviewed fast.
- Describe what a user sees before and after, and how you tested it.
- Screenshots or a short clip help a lot for UI changes. Use demo mode so no real data shows.
- By contributing you agree your work is licensed under the [MIT License](LICENSE).

## Using an AI coding agent

You are welcome to. Point it at [AGENTS.md](AGENTS.md), which lists the commands, the layout and the rules it must not
break. You are responsible for what it writes: read the diff and run the checks before you open the pull request.

## Conduct

Everyone taking part agrees to the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems go through
[SECURITY.md](SECURITY.md), not public issues.

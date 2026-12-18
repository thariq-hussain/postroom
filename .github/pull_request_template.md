## What changes

Before:

After:

## How I tested it

- [ ] `pnpm --filter @postroom/server exec tsc --noEmit`
- [ ] `pnpm --filter @postroom/server test`
- [ ] `pnpm --filter @postroom/web typecheck`
- [ ] `pnpm --filter @postroom/web test`

## Checklist

- [ ] Dry run still sends nothing, and nothing publishes without an approval
- [ ] Times use the app time zone helpers, not a fixed offset
- [ ] No secrets, personal handles, real hostnames or email addresses in code, tests or screenshots
- [ ] Database changes include a generated migration
- [ ] Docs updated if setup or behaviour changed

Closes #

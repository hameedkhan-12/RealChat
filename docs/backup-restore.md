# Database Backup and Restore

## Production migration command

```bash
npx prisma migrate deploy
```

Run this against the production `DATABASE_URL` during deployment. Never use
`prisma db push --accept-data-loss` in production. Never rewrite an
already-applied migration; add a new forward migration instead.

## Backup

```bash
pg_dump -h <host> -U <user> -d <database> -Fc -f realchat-<date>.dump
```

For managed Postgres (Neon), use the provider's point-in-time restore / branch
snapshot feature in addition to `pg_dump`.

## Restore

```bash
# Create an empty database first, then:
pg_restore -h <host> -U <user> -d <database> --clean --if-exists realchat-<date>.dump
```

After restore, run `npx prisma migrate deploy` to ensure the schema is at the
latest migration, then verify with `npx prisma migrate status`.

## Verification

- Confirm row counts for `Domain`, `Customer`, `ChatRoom`, `ChatMessage`,
  `CustomerResponses`, `Booking`.
- Confirm a sample conversation loads in the dashboard and widget.
- Re-run `npm run test:postgres` against a restored copy before cutover.
# Independent PostgreSQL deployment channel

This channel runs the existing portal against **PostgreSQL + PostgREST**, without a Supabase project or Supabase server. It is separate from the managed deployment. All channel implementation and configuration is in new files; the existing application and managed setup files are not edited.

The app still uses the `supabase-js` client library as a PostgREST HTTP client. Its `/rest/v1` calls are forwarded to PostgREST by the new same-origin route. The portal's own login/session API remains responsible for user authentication. The database bootstrap supplies the `anon`, `authenticated`, `service_role`, and `auth.uid()` compatibility contract needed by the existing migrations. PostgREST validates JWTs and enforces the existing PostgreSQL RLS policies. Public CMS images are stored in a local Docker volume through a new authenticated upload route.

## Start a fresh installation

Requirements: Docker Engine/Compose, Node.js 24 for credential generation, a new empty PostgreSQL volume, and a reachable portal origin. Use an HTTPS reverse proxy for a public server. Port 3000 binds to `127.0.0.1` by default; do not expose PostgreSQL or PostgREST directly.

From this directory:

```sh
node generate.mjs https://portal.example.org
docker compose --env-file .env config --quiet
docker compose --env-file .env up -d --build
docker compose --env-file .env ps
docker compose --env-file .env logs migrate
```

For a single-machine development run, omit the URL argument to use `http://localhost:3000`. Set `BIND_IP` in the generated `.env` only if the portal must bind to another host interface. The URL is compiled into the browser bundle, so rebuild the portal image if it changes. Mobile devices and TV players need a hostname they can reach; their `localhost` is not the server.

`generate.mjs` creates `postgres-channel/.env` and `private/` with random database, JWT, and session secrets. It refuses to overwrite existing credentials. Back up these files privately with the database and media volumes. Never commit or send `SERVICE_ROLE_KEY`, `POSTGRES_PASSWORD`, `AUTHENTICATOR_PASSWORD`, `JWT_SECRET`, or `AUTH_SESSION_SECRET` to a client.

Create the first administrator in an interactive terminal after the migration has completed:

```sh
docker compose --env-file .env run --rm -it migrate node postgres-channel/create-admin.mjs admin@example.org "Full Name"
```

The command prompts for a password without echoing it and refuses to run after an administrator already exists. Use a real private email address and a password of at least 12 characters.

On first startup, PostgreSQL creates the compatibility roles. `migrate.mjs` checks the existing migration manifest, applies all 13 academic migrations and both CMS SQL files to the same new database, records each checksum, and refuses to replay an already-applied file whose bytes changed. The portal starts after migration succeeds. The CMS device table remains private. This path is for a **fresh** database; it refuses to start migrations over an untracked existing public schema.

## Connect the companion clients

The generator writes two client artifacts under `postgres-channel/private/`. They contain the public `ANON_KEY`, never the service key:

| Client | Separate PostgreSQL-channel build |
| --- | --- |
| Flutter | In a **separate mobile checkout**, copy `private/mobile-supabase-config.dart` to its ignored `lib/config/supabase_config.dart`, then run the existing Flutter bootstrap/build steps. Pass `--dart-define=BACKEND_URL=https://portal.example.org` when the device needs a different reachable origin. The current managed checkout's config remains untouched. |
| Electron TV | In a **separate TV build checkout**, copy `private/tv.env` to `tv-player-app/.env.local` and run its existing build steps. Snapshot polling and cached display data continue to work. |

The mobile source lives in the [companion repository](https://github.com/abdullahshahporan/KUET-CSE-Automation-Mobile--App). Its existing [mobile setup guide](https://github.com/abdullahshahporan/KUET-CSE-Automation-Mobile--App/blob/master/docs/SETUP.md) covers Flutter tooling. The existing [academic setup guide](../docs/SETUP.md) explains the schema and role model.

## Verify the channel

Before starting Docker, from the web repository root:

```sh
npm ci
npm run check:migrations
node postgres-channel/check-schema.mjs
npm run verify
```

After startup, open the configured portal URL and check `docker compose --env-file .env logs migrate portal postgrest`. A public CMS read at `/rest/v1/cms_hero_slides?select=id` should return JSON; `/rest/v1/cms_tv_devices?select=id` must deny an anonymous request. Sign in with the administrator created above, then test an academic data read and an image upload. No default administrator password is generated.

## Current limits

- This channel supplies PostgreSQL REST and local `cms-images` storage. It does not provide the Supabase Realtime WebSocket protocol. Existing TV snapshot polling and mobile inbox polling continue, but live-sync indicators and any Realtime-only refreshes will not connect; users should refresh those screens manually.
- The application's optional FCM delivery still needs separate Firebase credentials and a scheduler for pending outbox dispatch. Without them, the in-app inbox remains available through polling.
- Existing managed Supabase records and stored images are **not** copied by this channel. Plan a separate, reviewed data and media transfer before moving an existing deployment.
- Production operation needs HTTPS, backups of `postgres_data` and `cms_media`, monitoring, and a tested restore. Keep the PostgreSQL and PostgREST services on the private Compose network.

PostgREST's [JWT role switching](https://docs.postgrest.org/en/stable/references/auth.html) and [Docker installation](https://docs.postgrest.org/en/v14/explanations/install.html) explain the compatibility layer. The images used here are the official [PostgreSQL 17](https://hub.docker.com/_/postgres) and [PostgREST](https://hub.docker.com/r/postgrest/postgrest/tags/) releases. Review image updates before deploying them.

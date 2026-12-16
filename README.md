# Music Hub

Music Hub is an open-source workspace for reviewing music in progress. Artists, producers and engineers can compare mixes, leave notes on the waveform and agree on exactly which version to release.

**[Try the live demo](https://hub.pleasance.org/)** · [Mobile preview](docs/screenshots/home-phone-en.webp) · [Architecture](#architecture) · [Self-hosting](#self-hosting) · [Development](#local-development) · [Deutsch](README.de.md)

In the demo, play **Night Bus** and jump to Lisa’s comment at **0:42** on V4. Is the snare too loud in the verse? Listen to the earlier mix, leave your own note and choose **Done with V4**. The demo runs in your browser with sample audio. You can try it without an account.

[![Night Bus in Music Hub, with four mixes and comments marked along the waveform](docs/screenshots/home-desktop-en.webp)](https://hub.pleasance.org/)

## From rough mix to sign-off

1. **Bring in a session.** Drop a folder of bounces and stems onto a project, or preview a [Dropbox import](#dropbox-import). Music Hub groups files into tracks and versions. Upload a new mix and the earlier audio stays alongside its feedback.
2. **Hear what changed.** Switch between versions and check loudness, true peak, stereo width and mono compatibility. Compare frequency bands with the previous mix or a reference track at matched loudness.
3. **Send one link.** Guests can listen on a phone without an account. Pin a link to a specific mix, follow the latest version for the band, or share only approved versions with a label. Control comments and downloads separately.
4. **Close the review.** Each listener can send their notes together. Project members with approval rights can sign off on the version they heard. The track shows who has responded and whose feedback is still pending.

### Back in the studio

- **Stems and sessions.** Keep revisions of individual stems. Export a ZIP for Ableton Live 12 with unwarped stems starting at bar one and open, timestamped comments from the latest mix as locators. Stems with unknown duration stay in the ZIP as audio files. Live 11 cannot open the set.
- **Albums and EPs.** Group tracks into sections, follow production stages on the board and share the whole project with one listening link. When merging duplicate tracks, sync local changes first and review the preview. A merge cannot be undone in one step.
- **Client delivery.** On the Studio plan, set a price per song and specify how many revisions it includes. Clients review MP3 previews, confirm any extra rounds and approve each song. After payment, clients can download the approved originals and optional stems. Bank transfers and Lightning payments go directly to the studio.

## Architecture

| Component | Responsibility |
| --- | --- |
| [Web](apps/web) | SvelteKit and TypeScript. The browser uploads and streams audio directly from object storage using signed URLs. |
| [API](apps/api/src/index.ts) | Hono on Bun. Handles authentication, project permissions, reviews and real-time events. |
| [Audio worker](apps/api/src/worker.ts) | Processes queued jobs with FFmpeg, generates MP3 previews and waveforms, measures mixes and estimates tempo and key. |
| [Database](packages/db) | PostgreSQL and Drizzle store project metadata, permissions, job state and migration history. |
| [Shared code](packages/shared) | Validation schemas, upload and import rules, and mix comparisons shared across clients and services. |

### CLI

The [command-line client](apps/cli) uses the same HTTP API and permissions as the web app. [Download a release](https://github.com/robinchoice/music-hub/releases/latest) and follow the [installation and verification guide](docs/cli-agents.md).

```sh
musichub login
musichub projects
musichub tracks --project "My EP"
musichub versions measure --project "My EP" --track "Side A" --json
```

Replace the example names with your own. Use `musichub --help --json` for the full command list. To build the executable locally, run `bun run build` in `apps/cli`.

### Read-only MCP pilot

Connect an MCP client to `https://hub.pleasance.org/mcp` over Streamable HTTP, or use `<APP_URL>/mcp` on your own instance. Sign in with an existing account and approve the `music:read` scope. You can revoke access in your account settings.

The seven [MCP tools](apps/api/src/routes/mcp.ts) cover projects, tracks, versions, feedback, the production overview and owner-only deliveries. They respect project permissions and provide no writes or file downloads. Public documentation is available separately at [llms.txt](https://hub.pleasance.org/llms.txt?lang=en).

## Local development

Use [Bun](https://bun.sh/) (see [package.json](package.json) for the pinned version), Docker Compose and FFmpeg with `ffprobe`. From a fresh checkout on macOS or Linux, run these commands from the repository root.

```sh
bun install --frozen-lockfile
cp .env.example .env
ln -s ../../.env apps/api/.env
docker compose up -d
```

Compose starts PostgreSQL and MinIO. Open the [MinIO console](http://localhost:9001), sign in with the local credentials in [docker-compose.yml](docker-compose.yml) and create a private bucket matching `S3_BUCKET` in `.env`. Check that the local `S3_ENDPOINT` points to port 9000.

```sh
bun run dev
```

Open [localhost:5173](http://localhost:5173). The API [health endpoint](http://localhost:3000/api/v1/health) reports when startup is complete. The API applies migrations automatically. Without SMTP, local sign-in links appear in the API log.

## Self-hosting

You need a domain with HTTPS, a server running Docker Compose, SMTP for sign-in emails and a private S3-compatible bucket with an HTTPS endpoint reachable from the browser.

```sh
git clone https://github.com/robinchoice/music-hub.git
cd music-hub
cp .env.production.example .env
```

Set `APP_URL` to the public HTTPS origin and fill in the database, storage and email settings in `.env`. Set a random, stable `MAGIC_LINK_SECRET` for hashing listener IP addresses. Production requires `SMTP_HOST`.

```sh
docker compose -f docker-compose.prod.yml up -d --build
```

Point your HTTPS reverse proxy at `127.0.0.1:3000` (the default web port). A minimal Caddyfile looks like this.

```caddyfile
music.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Check `/api/v1/health`, then test an upload and playback. The API attempts to configure bucket CORS for your app origin at startup. Back up both the PostgreSQL volume (`pgdata`) and the bucket. To update, pull the latest changes and repeat the Compose command.

### Dropbox import

Create a scoped Full Dropbox app with `files.metadata.read` and `files.content.read`. Register `<APP_URL>/api/v1/dropbox/callback`. Pass `DROPBOX_APP_KEY` and `DROPBOX_TOKEN_KEY` (32 random bytes encoded as Base64) to **both** the API and worker. If you use production Compose, add these variables to both services’ environment lists.

At `/import`, connect an account and choose a folder. Review the proposed tracks, versions and stems before starting the copy. The worker reads the scanned revisions and leaves the source files untouched.

## Tests and contributions

The integration suites require FFmpeg, a local PostgreSQL role with `CREATEDB` and Playwright browsers. After [local setup](#local-development), install the browsers once and run the checks from the repository root.

```sh
(cd apps/web && bunx playwright install --with-deps chromium webkit)
bun run check && bun run test && bun --bun run build
```

Use `bun run test` so the API and browser suites each get a disposable database. Direct `bun test` and `playwright test` commands bypass that isolation. For schema changes, run `bun run db:generate` and review the generated migration.

The [German maintainer guide](README.de.md) covers [deployment](README.de.md#deployment), [billing](README.de.md#tarife), [CLI releases](README.de.md#cli) and [operational checks](README.de.md#tests-und-prozessende).

## License

Music Hub is available under the [GNU Affero General Public License v3.0](LICENSE). On your first pull request, the bot will ask you to sign the [Contributor License Agreement](CLA.md) by comment. You retain copyright in your contributions. The agreement allows Music Hub to be offered under a commercial license alongside the AGPL.

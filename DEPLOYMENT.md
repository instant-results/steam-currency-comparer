# Public hosting path

The source is published on [GitHub](https://github.com/instant-results/steam-currency-comparer).
The app itself is still local; no public service has been deployed. The Python service and browser assets can be deployed
together on a host that supports a persistent Python process. There is no
separate frontend build and no browser-side API key.

Use Python 3.15 or newer for the server, including any container image.
The commands below assume an activated virtual environment. Check
`python --version` before installing dependencies. When upgrading an older
runtime, [create a fresh environment](README.md#2-install-and-start) or
rebuild the image, then install the requirements for the chosen server.

## Run locally

```powershell
python -m pip install -r requirements.txt
python serve_web.py
```

Open http://127.0.0.1:8765. The local launcher listens only on the loopback
interface. Serve `web/welcome.json` and `web/welcome.js` with the other web assets.
The seven-game example uses a static dataset and needs no outbound server
requests. Browsers load thumbnails from Steam's image CDN and display game
initials if unavailable. Live comparisons require server access to Steam and NBP.

## Serve with a production WSGI server

Install the optional hosting dependency, configure the exact browser origin,
and run one server process:

```powershell
python -m pip install -r requirements-web.txt
$env:WEB_ORIGIN = "https://your-domain.example"
$env:STEAM_PRICE_POLISHER_DATA_DIR = "C:\data\steam-price-polisher"
waitress-serve --listen=127.0.0.1:8765 --threads=4 --max-request-body-size=262144 --call steam_price_polisher.web_app:create_app
```

On Linux, set the same environment variables using your hosting platform and
use a writable persistent data directory such as `/var/lib/steam-price-polisher`.
The service account must be able to write to that directory. Mount this directory
on persistent storage if deploying a container.

Serve the static privacy notice at `/privacy` alongside the app. Before hosting,
review the notice for the actual operator, privacy contact, hosting and proxy logs,
retention, applicable legal bases and user rights. Check whether any storage
requires prior consent. The footer link provides information and collects no consent.

Place the service behind an HTTPS reverse proxy. Preserve the public Host
header, set request/body/time limits, and rate-limit job creation at the proxy.
`WEB_ORIGIN` must exactly match the public scheme and hostname (including a
nonstandard port, when applicable). Requests with other Host headers or POST
origins are rejected. Configure the proxy's health check to use that Host header
when requesting `GET /api/health`.

If client IPs are forwarded, configure Waitress to trust **only the actual
proxy IP**, using `--trusted-proxy=PROXY_IP` and
`--trusted-proxy-headers=x-forwarded-for`. Do not trust arbitrary forwarded
headers from public clients. Comparison admission uses a browser session and
is independent of forwarded IP addresses.

See the [Waitress runner documentation](https://docs.pylonsproject.org/projects/waitress/en/stable/runner.html)
for the production server and proxy settings.

## Current operational boundaries

- Run **one process / one replica**. Job ownership and the paced analysis queue
  are in memory. Multiple web threads are supported; multiple processes require
  a shared job store and distributed Steam pacing first.
- One analysis runs at a time, with at most 20 unfinished jobs and a bounded
  worker queue. Completed results expire after one hour. The server keeps up
  to 100 results within a separate 64 MiB budget for compressed rows, product
  IDs and serialized metadata. It considers newer results first and skips any
  that exceed the remaining budget. Active jobs are exempt. Process memory
  also includes Python objects, discovery data and uncompressed responses.
  Busy clients receive a retryable HTTP 429 response.
- One unfinished job per anonymous browser session and at most 1,000 wishlist games
  per analysis. There is no application-level IP or per-minute submission limit.
  Retained jobs and the worker queue remain bounded. Large cold wishlists can
  take many minutes because Steam calls are paced at 1.5-second intervals.
- Cancelling a waiting job immediately frees its queue slot and client allowance.
  Running jobs retain their slot until the worker stops. An in-flight request
  may finish first. Completed prices remain cached for the next attempt.
- Forward `Cookie` and `Set-Cookie` and preserve the [HTTP 428 response](docs/USAGE.md#anonymous-browser-sessions).
  HTTPS origins use a signed `__Host-` session cookie with `Secure`, `HttpOnly`,
  `SameSite=Strict` and `Path=/`. Local HTTP previews omit the prefix and
  `Secure`. Each app instance generates its own signing key in memory.
  Clearing cookies allows a new session. Keep edge rate limits in place.
- Results use unguessable job IDs **and** separate bearer tokens. There is no
  public result listing. Tokens stay in tab-scoped session storage, allowing refresh to reconnect.
  Closing the tab loses access. Server restarts lose jobs, but retain the price cache.
  Profile input and selected regions are stored with the job token in tab-scoped
  session storage to restore attribution and retry settings.
- Public wishlists only. The web service ignores `STEAM_COOKIE` and never reads
  `wishlist.txt`. Optional `STEAM_WEB_API_KEY` is server-side configuration for
  vanity URLs. The browser cannot supply Steam credentials.
- Profile attribution remains in the private result until it expires (one hour). The SQLite
  database stores game prices and exchange rates, not profile-to-wishlist links.
- Do not log request bodies, Authorization, Cookie or Set-Cookie headers at the proxy. The local
  launcher disables access logs, and browser error messages omit raw upstream
  exceptions, request URLs, and local paths.

Before opening to the public, configure HTTPS, persistent storage, trusted proxy
handling, and edge abuse controls on the chosen host. Run a live public wishlist
smoke test and measure request limits there. A local bounded live test retrieved 755 wishlist games and compared three of
them successfully. Repeat this check on the deployment host; a full-wishlist
run and production load test remain outstanding. A separate seven-game live
example completed locally on 2026-09-23 for the README screenshots; that was
not a public-host load test.


## Work remaining before a public beta

The intended hosting direction is a free public website with a few non-intrusive
ads, potentially covering operating costs. Accounts, subscriptions, and billing
are not part of the agreed direction. Hosting and advertising are not implemented.

The current code still needs a focused service-readiness review:

- Validate [comparison turns](docs/USAGE.md#comparison-turns) under sustained
  traffic. Include slow discovery, retries and memory held by suspended jobs
  when choosing scan limits. More replicas require shared job state and Steam pacing.
- Completed-result retention is separate from active-work admission. Measure real
  process-memory use and tune the snapshot budget on the deployment host.
- Evaluate broader IP and global abuse limits. Add operation-specific search and HTTP
  burst limits and measured work budgets before public hosting.
  Removing the old three-starts-per-minute quota is not a complete public abuse policy.
- Review throttling and retry behavior. Web retries cap delays at 15 seconds,
  including numeric upstream `Retry-After` values; date-form values are not parsed.
- Add useful worker/queue/cache monitoring, deployment and rollback procedures,
  storage maintenance, and abuse controls. `/api/health` reports application
  status and version, but does not establish worker or upstream health.
- Decide whether jobs should survive restarts. Today only cached prices and
  exchange rates persist.
- Recheck applicable data-use terms, privacy disclosures, and any selected ad
  provider's requirements before hosting. External ads would require narrowly
  scoped changes to the current Content Security Policy.

These are planning notes, not completed safeguards or authorization to deploy.

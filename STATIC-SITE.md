# Public site and service desk

The public restaurant site and the staff dashboard are deployed separately.

```
Public visitors                    Staff + phone agent
https://fifthavenuesushi.ca        https://app.fifthavenuesushi.ca
static HTML/CSS/JS on a CDN   -->  Node service, Postgres, Vapi webhook
        reservations.js          /api/reservation-availability
        site-config.js           /api/reservations
```

The public site never runs Node. The dashboard and API keep running on the
existing Render web service, also reachable at its onrender.com address.

## Render setup

The Blueprint in `render.yaml` defines both services.

### Public static site

- Runtime: **Static**
- Branch: `demo/first-build-2026-10-30`
- Build command: `node work/build-static.cjs`
- Publish directory: `dist`
- Environment variable: `API_ORIGIN=https://fifth-avenue-demo.onrender.com`
- Custom domain: `fifthavenuesushi.ca` (with `www` redirecting to the apex)
- Auto-deploy: off (manual deploys, matching the web service)

The build copies only the marketing pages and their assets into `dist/`. Staff
pages, the server code, tests, and data are never published.

### Web service

The existing service keeps the dashboard, API, Postgres, and Vapi webhook. It
has two relevant environment variables:

- `STATIC_ORIGIN=https://fifthavenuesushi.ca`
- `ALLOWED_HOSTS=https://app.fifthavenuesushi.ca,https://fifth-avenue-site.onrender.com`

`STATIC_ORIGIN` is the public site origin used in CORS responses, so the
reservation form on the real domain can load availability and submit requests.
It also makes the API host redirect its marketing pages (and `/`) to the public
site. `ALLOWED_HOSTS` accepts the staff subdomain and the legacy onrender static
address in both the host check and CORS.

Staff sign-in stays at `/login.html` on the web service:

```
https://app.fifthavenuesushi.ca/login.html
```

The onrender.com address keeps working. The API host's `/` is not a staff entry
point; it redirects to the marketing site.

If the public or staff hostname changes, update these values:

1. The public site URL in the web service's `STATIC_ORIGIN`.
2. The staff hostname in the web service's `ALLOWED_HOSTS`.
3. The API URL in the static site's `API_ORIGIN`.

Then redeploy both. In Render, saving an environment variable alone does not
restart the service; run a manual deploy afterward.

### Applying the split

If the Blueprint is connected in Render, sync it. Render will create
`fifth-avenue-site` and update the web service.

If the Blueprint is not connected, create a Static Site manually with the
settings above and add `STATIC_ORIGIN` to the web service.

Deploy the static site first or the web service first; both should be deployed
before staff rely on the new reservation flow.

## Local development

Same-origin development still works exactly as before:

```
npm run dev
# http://localhost:3000/
```

To exercise the split locally:

```
npm run build:static
npm run preview:static
```

In a second terminal, allow the static preview origin:

```
$env:STATIC_ORIGIN='http://localhost:4000'; npm run dev
```

Then open http://localhost:4000/. The reservation form calls
http://localhost:3000/api/ and the browser exercises the real CORS preflight.

`dist/` is generated and ignored by Git and Docker.

## Adding a marketing page

Add the file to the `files` list in `work/build-static.cjs` and to
`marketingPages` in `work/preview.cjs` if the API host should redirect it.

## Tests

`npm test` includes:

- `check-static-build.cjs` — only marketing files are published, the API base is
  injected, and staff/server files stay out.
- `check-hosting.cjs` — static-origin CORS, preflight, reservation creation from
  the public origin, marketing redirects, and rejection of unknown origins.

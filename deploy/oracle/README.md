# Oracle Always Free deployment

This moves the **staff app + database** off Render onto one always-on Oracle Cloud
VM. The marketing site (`fifthavenuesushi.ca`) stays on Render's free static
hosting and keeps working unchanged.

```
Cloudflare DNS (fifthavenuesushi.ca zone)
├── fifthavenuesushi.ca      → Render static site          (unchanged)
└── app.fifthavenuesushi.ca  → Cloudflare Tunnel           (new)
                                  │
                                  ▼
                        Oracle VM (Ubuntu 24.04, arm64)
                        ├── app       node work/preview.cjs  :3000
                        ├── postgres  postgres:17-alpine     (named volume)
                        └── tunnel    cloudflared            (outbound only)
```

Why a tunnel: the domain's DNS is already on Cloudflare (`fred.ns.cloudflare.com`),
so `app.fifthavenuesushi.ca` can point at a tunnel with **no open HTTP ports**, no
public-IP dependency, and free TLS. A Caddy profile is included if you ever want to
serve 80/443 directly instead.

Everything in this folder is inert until you run it on the VM. Nothing here changes
the live Render services.

---

## 0. Before you start

Collect these:

| Thing | Where |
|---|---|
| Oracle Cloud account (upgraded to Pay As You Go, see [§10](#10-keeping-it-free)) | cloud.oracle.com |
| Cloudflare access to the `fifthavenuesushi.ca` zone | dash.cloudflare.com |
| `VAPI_WEBHOOK_SECRET` value | Render → `fifth-avenue-demo` → Environment |
| Staff manager login (`Kyle M` / code `0160` / PIN `0160`) | for the data export |
| A quiet window (e.g. after close) | the switch takes ~10 minutes |

Server size: **VM.Standard.A1.Flex, 2 OCPU, 12 GB RAM, 100 GB boot volume**. All of
that is inside Always Free.

---

## 1. Create the VM

Oracle Console → **Compute → Instances → Create instance**:

- **Image:** Canonical Ubuntu 24.04 (aarch64)
- **Shape:** Ampere → `VM.Standard.A1.Flex`, **2 OCPU**, **12 GB**
- **Boot volume:** 100 GB (Always Free allows 200 GB total)
- **Networking:** create/select a VCN with a public subnet, **assign a public IPv4**
- **SSH keys:** upload your public key
- **Region:** your **home region** (Always Free only applies there)

If you see "out of host capacity", try the other availability domain or wait. The
Pay As You Go upgrade in §10 also removes that restriction.

## 2. Lock the network down

Instance → **Attached VNICs → Security Lists → Default Security List**, ingress:

| Port | Source | Why |
|---|---|---|
| 22/tcp | **your IP only** | SSH administration |
| 80, 443 | 0.0.0.0/0 | **only if** you use the Caddy profile; skip with a tunnel |

Do **not** open 3000 or 5432. With the tunnel profile nothing but SSH is reachable
from the internet.

On the VM:

```bash
sudo ufw allow from <YOUR_IP> to any port 22 proto tcp
sudo ufw --force enable
# Caddy profile only:
# sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
```

Disable SSH password auth in `/etc/ssh/sshd_config` (`PasswordAuthentication no`)
and `sudo systemctl reload ssh`.

## 3. Base setup

```bash
sudo apt-get update && sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl gnupg git ufw

sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"   # log out and back in for this to apply
```

Optional but useful: a 2 GB swap file, and `unattended-upgrades` for security
patches.

## 4. Put the code on the VM

```bash
sudo mkdir -p /opt/fifth-avenue && sudo chown "$USER":"$USER" /opt/fifth-avenue
git clone https://github.com/patrickcabel/fifth-avenue-remake.git /opt/fifth-avenue
cd /opt/fifth-avenue
git checkout demo/first-build-2026-10-30
```

If the repository is private, add a read-only **deploy key** to GitHub first
(Repository → Settings → Deploy keys), or `rsync` the working tree up instead of
cloning. The VM only needs read access.

## 5. Configure the environment

```bash
cd /opt/fifth-avenue/deploy/oracle
cp .env.example .env
openssl rand -hex 24          # paste as POSTGRES_PASSWORD
nano .env
chmod 600 .env
```

Fill in:

- `POSTGRES_PASSWORD` — the hex string above (URL-safe, no escaping needed)
- `VAPI_WEBHOOK_SECRET` — copy from the Render service environment
- `CLOUDFLARE_TUNNEL_TOKEN` — see §6 (tunnel profile only)
- Leave `PUBLIC_ORIGIN` / `STATIC_ORIGIN` as they are

Prepare the data and backup folders with the container user's UID:

```bash
sudo install -d -o 1000 -g 1000 data backups
```

## 6. Create the Cloudflare Tunnel

Cloudflare **Zero Trust → Networks → Tunnels → Create a tunnel**:

1. Type **Cloudflared**, name it `fifth-avenue`.
2. Copy the connector token (`eyJ...`) into `CLOUDFLARE_TUNNEL_TOKEN`.
3. **Public Hostname:** subdomain `app`, domain `fifthavenuesushi.ca`,
   service type **HTTP**, URL **`app:3000`**.
4. Save. Cloudflare creates the proxied `app` CNAME automatically.

If an existing `app` record points at `fifth-avenue-demo.onrender.com`, delete it
first (or let Cloudflare replace it) so the tunnel record is the only one.

> Caddy alternative: skip the tunnel, set `APP_DOMAIN`, point an **A record** at the
> VM's public IP with the proxy **off**, open 80/443, and use
> `--profile caddy` in every command below.

## 7. Start the stack

```bash
cd /opt/fifth-avenue/deploy/oracle
docker compose --profile tunnel up -d --build
docker compose logs -f app
```

Expected in the log:

```
Database schema ready. Loaded 0 requests.
```

There should be **no** `Vapi tool listener: port 3002` line: with `PUBLIC_ORIGIN`
set, the Vapi tools are served on `/vapi/tools` on the main port, through the
tunnel.

Quick check:

```bash
curl -fsS http://127.0.0.1:3000/api/health   # from the VM only
# {"ok":true,"database":{"backend":"postgres","ready":true,...}}
```

Or through the tunnel: `curl -fsS https://app.fifthavenuesushi.ca/api/health`.

## 8. Move the data

1. Open `https://fifth-avenue-demo.onrender.com/dashboard.html` and sign in as
   `Kyle M` with code `0160` and PIN `0160` (the free service may take ~50 s to
   wake).
2. **Backups → Download database backup.** Save the JSON file.
3. Copy it to the VM:

   ```bash
   scp fifth-avenue-db-*.json ubuntu@<VM_IP>:/opt/fifth-avenue/deploy/oracle/backups/
   ```

4. On the VM, restore it (the app is stopped, verified, and a safety copy of the
   empty database is written first):

   ```bash
   cd /opt/fifth-avenue/deploy/oracle
   ./restore.sh backups/fifth-avenue-db-YYYY-MM-DD....json
   ```

5. Confirm the row counts match the export summary:

   ```bash
   docker compose exec -T postgres psql -U fifth_avenue -d fifth_avenue \
     -c "select count(*) as requests from fifth_requests" \
     -c "select count(*) as staff from fifth_staff_users" \
     -c "select count(*) as menu from fifth_menu_items"
   ```

Staff PINs come across in the snapshot, so `Kyle M / 0160` works on the new host
with no extra setup.

## 9. Cut over

Do this in the quiet window, in this order. Keep the gap between step 1 and step 4
under ~10 minutes.

1. **Final export** from the Render dashboard (repeat §8 step 1) and
   `./restore.sh` it on the VM, so nothing booked during setup is lost.
2. **Verify** `https://app.fifthavenuesushi.ca/api/health` shows
   `"backend":"postgres"` and `"ready":true`, and that the login page loads. On the
   VM, `./verify.sh` runs the same checks in one go.
3. **Sign in** to `https://app.fifthavenuesushi.ca/dashboard.html` as
   `Kyle M / 0160 / 0160` and confirm the reservation/order lists look right.
4. **Point the static site at the new API:** Render → `fifth-avenue-site` →
   Environment → `API_ORIGIN=https://app.fifthavenuesushi.ca`, then
   **Manual Deploy → Deploy latest commit**. This rebuilds `site-config.js`; check
   it afterwards:

   ```bash
   curl -s https://fifthavenuesushi.ca/site-config.js
   # window.FIFTH_AVENUE_API = "https://app.fifthavenuesushi.ca";
   ```

   Until this rebuild finishes, the public reservation form still writes to the
   Render database. Do not linger here.
5. **Update Vapi:** change each tool's Server URL to
   `https://app.fifthavenuesushi.ca/vapi/tools`, keep the existing bearer
   credential (`VAPI_WEBHOOK_SECRET`), then publish the tools and assistant.
6. **Test one real reservation** end to end: submit from
   `https://fifthavenuesushi.ca/reservations.html`, confirm it appears on the new
   dashboard, and confirm the caller flow still works.

Tell staff to use `https://app.fifthavenuesushi.ca` from now on. Leave the Render
service in place but unused.

## 10. Keeping it free

While the tenancy is still a free-tier account, Oracle may reclaim an instance that
looks idle for 7 days (CPU 95th percentile under 20%, network under 20%, memory
under 20%). Upgrading removes that risk:

1. Console → **Upgrade** in the top banner → Pay As You Go.
2. Always Free resources stay **$0**; you are billed only above the limits.
3. Set a **Budget** (Billing → Budgets) with a **$1** alert.
4. Add a **compartment quota** so over-provisioning is impossible, e.g. cap A1 at
   2 OCPU / 12 GB and block storage at 200 GB.

Monthly cost at these sizes: **US$0.00**.

## 11. Day-2 operations

**Backups.** Install the nightly job:

```bash
chmod +x /opt/fifth-avenue/deploy/oracle/backup.sh
crontab -e
# 15 4 * * * cd /opt/fifth-avenue/deploy/oracle && ./backup.sh >> /var/log/fifth-avenue-backup.log 2>&1
```

`backup.sh` writes the app's verified JSON snapshot (14 days) plus a `pg_dump`
custom-format copy (30 days) into `deploy/oracle/backups/`. The app's own small
hourly JSON copies stay inside the data volume (`deploy/oracle/data/backups`) and
are not part of this rotation. Copy the `backups/` folder off-site (rclone to
Oracle Object Storage is pre-wired but commented out; 20 GB is free).

**Restore drill.** Once a month, restore the newest snapshot into a scratch VM or a
spare Compose project and confirm the dashboard loads. A backup you have never
restored is not a backup.

**Updates.**

```bash
cd /opt/fifth-avenue
git pull
cd deploy/oracle
docker compose --profile tunnel up -d --build
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null  # sanity
```

For Postgres major upgrades, take a dump first and bump the image tag deliberately.

**Monitoring.** Point a free uptime monitor (UptimeRobot, or Cloudflare Health
Checks) at `https://app.fifthavenuesushi.ca/api/health`, expecting HTTP 200 with
`"ready":true`. Add `docker compose ps` and `df -h` to a weekly check, and watch
disk usage of `pgdata` and `backups`.

**Logs.**

```bash
docker compose logs -f --tail=200 app
docker compose logs -f --tail=200 postgres
```

## 12. Rollback

The Render service and database stay untouched until you delete them, so rollback
is a DNS change:

1. Cloudflare DNS: change `app` back to a **DNS-only CNAME** pointing at
   `fifth-avenue-demo.onrender.com`.
2. Render → `fifth-avenue-site` → set `API_ORIGIN` back to
   `https://fifth-avenue-demo.onrender.com` and redeploy.
3. Vapi → restore the old Server URL.
4. Anything written to the Oracle database after cutover must be re-entered (or
   restored) on Render; there is no automatic two-way sync. This is why the cutover
   window should be quiet.

Keep Render running for at least **two weeks** of clean operation, then suspend the
web service and only then delete the free Postgres database.

## 13. Known limits of this setup

- The marketing site stays on Render's static hosting; only `app.` moves.
- No managed Postgres: you own upgrades, `pg_dump`, and restore drills.
- Single VM, single database: a host failure is a full outage. Snapshots are not
  backups, so keep the off-site copy.
- arm64 images: `node:24-alpine`, `postgres:17-alpine`, `caddy`, and `cloudflared`
  all publish arm64 builds, so the existing `Dockerfile` works unchanged.
- Free-tier idle reclamation applies until the PAYG upgrade (§10).
- The dashboard streams events over SSE; the tunnel and Caddy both pass
  `text/event-stream` through, and the Caddyfile deliberately disables compression.

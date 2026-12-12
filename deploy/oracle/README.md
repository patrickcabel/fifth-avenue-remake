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
                        Oracle VM (Ubuntu 24.04, x86_64)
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
| Oracle Cloud account (free tier; no payment method added) | cloud.oracle.com |
| Cloudflare access to the `fifthavenuesushi.ca` zone | dash.cloudflare.com |
| `VAPI_WEBHOOK_SECRET` value | Render → `fifth-avenue-demo` → Environment |
| Staff manager login (`Kyle M` / code `0160` / PIN `0160`) | for the data export |
| A quiet window (e.g. after close) | the switch takes ~10 minutes |

Server size for this deployment: **`VM.Standard.E2.1.Micro`** (x86_64, 1 OCPU,
1 GB RAM, always-free eligible), **100 GB boot volume**, plus **2 GB swap**.
Because only one micro fits in the total always-free block-storage allowance,
100 GB is what's available; shrink if you already use other volumes.

Preferred if capacity exists: **`VM.Standard.A1.Flex`, 2 OCPU, 12 GB RAM,
100 GB boot, Ubuntu 24.04 aarch64**. Oracle's Toronto home region frequently
reports "Out of capacity" for A1; the micro above is the verified fallback.
Compose tuning in this repo targets **1 GB RAM**; extra memory just helps.

---

## 1. Create the VM

Oracle Console → **Compute → Instances → Create instance**:

- **Image:** Canonical Ubuntu 24.04 (x86_64; aarch64 if on A1)
- **Shape:** `VM.Standard.E2.1.Micro`, **1 OCPU**, **1 GB**, always-free eligible
  (or `VM.Standard.A1.Flex` 2 OCPU / 12 GB on Ampere if capacity allows)
- **Boot volume:** 100 GB (Always Free allows 200 GB total across instances;
  volumes are thin-provisioned — `df` will show the full 100 GB)
- **Networking:** create/select a VCN with a public subnet, **assign a public IPv4**
- **SSH keys:** upload your public key (Networking → Advanced options →
  **Paste public key**, not Basic information)
- **Region:** your **home region** (Always Free only applies there)

If you see "Out of capacity" for A1, switch to `VM.Standard.E2.1.Micro` (x86_64,
Ubuntu 24.04 non-aarch64); it draws from the separate always-free micro pool.
Two micros are always-free total. A payment method is **not** required to stay
on always-free resources.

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
sudo apt-get install -y ca-certificates curl git

# Ubuntu-packaged Docker + Compose v2 (verified on Ubuntu 24.04).
sudo apt-get install -y docker.io docker-compose-v2
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"   # log out and back in for this to apply
```

**Add swap before anything else.** On a 1 GB micro it's the difference between
"slow" and "OOM-killed". On a 12 GB A1 it's insurance.

```bash
sudo fallocate -l 2G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=2048
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab   # survive reboots
printf 'vm.swappiness=20\n' | sudo tee /etc/sysctl.d/99-swap.conf
sudo sysctl -w vm.swappiness=20
free -m    # confirm 2047 MB swap
```

Also consider `unattended-upgrades` for security patches.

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
- `PUBLIC_ORIGIN` / `STATIC_ORIGIN` — leave as they are
- Cloudflare Tunnel credentials — see §6 (tunnel profile only); no token env
  var is needed with the shipped locally-managed `cloudflared-config.yml`

Prepare the data and backup folders with the container user's UID:

```bash
sudo install -d -o 1000 -g 1000 data backups
```

## 6. Create the Cloudflare Tunnel

Two ways. The shipped `cloudflared-config.yml` uses **locally-managed**
ingress (no Cloudflare Zero Trust onboarding required).

### Locally-managed (what this kit ships)

On **any** machine with `cloudflared` (it doesn't have to be the VM):

```bash
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
  -o cloudflared && chmod +x cloudflared      # cloudflared-windows-amd64.exe on Windows

./cloudflared tunnel login                    # pick the fifthavenuesushi.ca zone
./cloudflared tunnel create fifth-avenue      # prints a UUID + credentials JSON path
./cloudflared tunnel list                     # note the UUID
```

`cloudflared tunnel login` writes `~/.cloudflared/cert.pem`; `tunnel create`
writes `~/.cloudflared/<UUID>.json`. On the VM:

```bash
mkdir -p cloudflared-creds
# copy <UUID>.json into cloudflared-creds/
sudo chown -R 1000:1000 cloudflared-creds
```

Edit the repo's `cloudflared-config.yml` (mounted read-only inside the
container at `/etc/cloudflared/config.yml`):

```yaml
tunnel: <UUID>                                    # from cloudflared tunnel list
credentials-file: /etc/cloudflared/creds/<UUID>.json
ingress:
  - hostname: app.fifthavenuesushi.ca
    service: http://app:3000                      # NOT localhost; app is the compose service
  - service: http_status:404
```

Validate before starting: `cloudflared tunnel --config cloudflared-config.yml ingress validate`.

**DNS:** if an existing `app` record points at `fifth-avenue-demo.onrender.com`,
change it; if none exists, create one. Target `<UUID>.cfargotunnel.com`, proxied.
(`cloudflared tunnel route dns fifth-avenue app.fifthavenuesushi.ca` can create
it, but will refuse while a conflicting `app` record exists.)

```text
CNAME  app  →  <UUID>.cfargotunnel.com   proxied
```

### Token-based (Cloudflare Zero Trust dashboard)

If your account has Zero Trust activated: **Zero Trust → Networks → Tunnels →
Create a tunnel → Cloudflared**, name `fifth-avenue`, add Public Hostname
`app.fifthavenuesushi.ca` → HTTP `app:3000`, copy the connector token, then
replace the compose `tunnel` service `command`/`volumes` with:

```yaml
command: tunnel --no-autoupdate run
environment:
  TUNNEL_TOKEN: ${CLOUDFLARE_TUNNEL_TOKEN:-}
```

and set `CLOUDFLARE_TUNNEL_TOKEN`. Save; Cloudflare creates the proxied CNAME
(removing any conflicting `app` record first).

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

**This deployment stays always-free; no payment method is added.** On a Free
Tier account you cannot provision anything outside Always Free resources, which
helps. Oracle Free Tier limits you to 2 always-free micros + 200 GB block
storage + always-free object storage in your home region; it does not require a
card. You are protected from charges — nothing bills until you upgrade.

**Idle reclamation.** While the tenancy is a Free Trial/Free Tier account,
Oracle *may* reclaim an instance that looks idle for 7 days (CPU 95th percentile
under 20%, network under 20%, memory under 20%). A Fifth Avenue dashboard that
only staff touch + an hourly check-in can look idle. Mitigations without paying:

- Run the kit's verified nightly `backup.sh`; keep a recent off-site copy.
- Occasionally SSH in, or point a **free uptime monitor** at
  `https://app.fifthavenuesushi.ca/api/health` (see §11) — real inbound
  traffic through the tunnel counts as activity.
- Keep Render in place as rollback (§12) until reclamation risk is acceptable.

**Optional upgrade (only if you choose to pay; not required for this site).**
1. Console → **Upgrade** in the top banner → Pay As You Go.
2. Always Free resources stay **$0**; you are billed only above the limits.
3. Set a **Budget** (Billing → Budgets) with a **$1** alert.
4. Add a **compartment quota** so over-provisioning is impossible, e.g. cap A1 at
   2 OCPU / 12 GB and block storage at 200 GB. (Never provision beyond Always
   Free if you want $0.)

Monthly cost at these sizes: **US$0.00**.

## 11. Day-2 operations

**Backups.** Install the nightly job. Run backups as the user that owns this
directory **and** can reach Docker; on this 1 GB VM that's `opc`. Make sure
`data`, `backups`, `.env`, `cloudflared-creds`, and `cloudflared-config.yml`
are readable/writable as needed, and `backups/`, `data/`, `backups/postgres`,
`backups/pg` are owned by UID 1000 (the container's `node` user).

```bash
chmod +x /opt/fifth-avenue/deploy/oracle/backup.sh
( sudo -u opc crontab -l 2>/dev/null; echo \
  '15 4 * * * cd /opt/fifth-avenue/deploy/oracle && ./backup.sh >> /var/log/fifth-avenue-backup.log 2>&1' \
) | sudo -u opc crontab -
sudo touch /var/log/fifth-avenue-backup.log
sudo chown opc:opc /var/log/fifth-avenue-backup.log
```

```bash
# verify permissions for the container's node user (UID 1000)
sudo install -d -o 1000 -g 1000 data backups backups/postgres backups/pg
```

`backup.sh` writes the app's verified JSON snapshot (14 days) plus a `pg_dump`
custom-format copy (30 days) into `deploy/oracle/backups/`. The app's own small
hourly JSON copies stay inside the data volume (`deploy/oracle/data/backups`) and
are not part of this rotation.

**Off-site copies.** Backups on the VM aren't safe. Options, in order of effort:

1. *Pull to your machine.* The deployed instance syncs nightly to
   `~/FifthAvenueBackups` on the admin workstation (scheduled task
   `FifthAvenueBackupsPull`, 4:30 AM; run
   `~/FifthAvenueBackups/Pull-FifthAvenueBackups.ps1`, or simply
   `scp -i key -r user@<VM_IP>:/opt/fifth-avenue/deploy/oracle/backups/. ~/FifthAvenueBackups/`
   with `sudo` on the VM if file permissions block reads). Backups contain staff
   PIN hashes; store them securely. Files under `backups/` include `.json`
   snapshots + `.dump`; `app/postgres/` holds pre-restore safety copies.
2. *Oracle Object Storage.* `backup.sh` has commented `rclone` lines. Create an
   always-free bucket (10 GiB) + an S3-compatible **Customer secret key** or
   OCI API key, `rclone config` a remote named `oci`, then uncomment. (Oracle
   Console's generated-secret view doesn't always reveal copyable value; API-key
   setup is more reliable.) 10–20 GB free.
3. *Cloudflare R2 / Backblaze B2.* Requires adding a billing profile even for
   free quota; only choose this if that's acceptable.

**Restore drill.** Once a month, restore the newest snapshot into a scratch VM or a
spare Compose project and confirm the dashboard loads. A backup you have never
restored is not a backup.

**Automatic updates.** A systemd timer polls the public GitHub production branch,
`demo/first-build-2026-10-30`, every two minutes, so pushes normally reach Oracle
within two minutes. This is outbound-only: it needs no GitHub secret, webhook
endpoint, self-hosted runner, or additional inbound firewall rule.

The root-owned deploy script fast-forwards the branch, preserves the VM's live
Cloudflare Tunnel config, rebuilds with
`docker compose --profile tunnel up -d --build`, and waits for the app health
check. It never runs `docker compose down` or removes volumes, so the Postgres
`pgdata` volume remains in place. The VM's `.env`, tunnel credentials, and
data/backups stay local and ignored by Git.

One-time installation on the VM (from `/opt/fifth-avenue`):

```bash
sudo install -o root -g root -m 0755 deploy/oracle/auto-deploy.sh /usr/local/sbin/fifth-avenue-auto-deploy
sudo install -o root -g root -m 0644 deploy/oracle/fifth-avenue-auto-deploy.service /etc/systemd/system/
sudo install -o root -g root -m 0644 deploy/oracle/fifth-avenue-auto-deploy.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now fifth-avenue-auto-deploy.timer
sudo systemctl start fifth-avenue-auto-deploy.service
```

Check or trigger a deployment with:

```bash
systemctl list-timers fifth-avenue-auto-deploy.timer
sudo systemctl start fifth-avenue-auto-deploy.service
sudo journalctl -u fifth-avenue-auto-deploy.service -n 100 --no-pager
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
- **RAM.** On a 1 GB micro, run only the `tunnel` profile (not `caddy`), don't
  `docker compose build` on the VM if avoidable (build in CI or on your machine
  and `docker load`, or just accept slower builds with swap). Compose caps
  `mem_limit` for `app`/`postgres`/`tunnel`; verified to fit 1 GB + 2 GB swap.
  **Postgres** runs `shared_buffers=96MB`, `max_connections=20`, `work_mem=2MB`,
  `maintenance_work_mem=32MB`, `shm_size=128m`; **app** runs
  `NODE_OPTIONS=--max-old-space-size=256`, `PG_POOL_MAX=4`. Data is tiny.
- **Architecture.** On `VM.Standard.E2.1.Micro`, x86_64 images
  (`node:24-alpine`, `postgres:17-alpine`, `caddy`, `cloudflared`) all work;
  pick the `cloudflared-linux-amd64` binary. On `VM.Standard.A1.Flex` (aarch64),
  choose `cloudflared-linux-arm64`; the same OCI images publish arm64 builds,
  so the existing `Dockerfile` works unchanged on A1.
- Free-tier idle reclamation applies until the PAYG upgrade (§10); this
  deployment intentionally stays always-free.
- The dashboard streams events over SSE; the tunnel and Caddy both pass
  `text/event-stream` through, and the Caddyfile deliberately disables compression.

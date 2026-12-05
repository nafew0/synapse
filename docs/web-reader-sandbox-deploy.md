# Web reader: move it to synapse-sandbox and connect Synapse

Today the web reader (`BdREN-Innovation/web-reader`) runs only on Imtiaz-VM (`~/web-reader`, an
rsync copy), and only dev uses it, on `http://127.0.0.1:3088`. Production needs it on a host
that synapse-main can reach. This guide puts it on **synapse-sandbox**, next to Docling, RAG and
the code interpreter, and serves it as **`https://reader.bdren.ai`** through the sandbox's Caddy,
the same way Docling is served as `kb.bdren.ai`.

Background: [`webpage-reader-tool-plan.md`](webpage-reader-tool-plan.md),
[`web-reader-plan.md`](web-reader-plan.md), `kb/decisions/self-hosted-web-reader.md`,
`kb/gotchas/jina-reader-self-host.md`.

Hosts:
- **sandbox**: `ssh synapse-sandbox` (203.96.189.202). Caddy, RAG, Docling, interpreter, Langfuse.
- **app**: `ssh synapse-main` (203.96.189.213). Synapse under PM2.
- **vm**: `ssh Imtiaz-VM` (203.96.189.220). Dev server, and the web reader until step 6.

## What runs

Four containers from `compose.yml`, plus `compose.sandbox.yml` on the sandbox:

| Container | Role | Limits |
|---|---|---|
| `web-reader-reader-N` | Jina Reader (headless Chrome + text extraction), on an `internal` network with no route out | `READER_CPUS` (2) and `READER_MEMORY` (4g) **per copy**; `READER_COPIES` copies |
| `web-reader-egress` | squid: the reader's only way out. Ports 80/443 to public addresses only; refuses private, loopback, link-local and **203.96.189.0/24** (so the reader can't reach the sandbox's own services or the app server) | 256 MB |
| `web-reader-images` | Node image fetcher behind `GET /image?url=&referer=`: fetches one image through egress, checks its type from the bytes (PNG, JPEG, GIF, WebP, AVIF) and its size (`IMAGE_MAX_BYTES`, 10 MB) | 0.5 CPU, 256 MB |
| `web-reader-gateway` | nginx: the only way in. Bearer token, strips cookies and `X-Proxy-Url`, caps reads at once (`READER_MAX_ACTIVE`, 503 past it), spreads reads over the copies | 64 MB |

## Room on the sandbox (checked read-only, 2026-12-05)

| | Value |
|---|---|
| CPUs / memory | 8 vCPU, 31 GB; about 22 GB available |
| Load average | about 2.6 |
| Biggest users | Docling (capped 4 CPU / 4 GB, 2.3 GB in use), sandbox-runner (1.2 GB), Langfuse (about 2.5 GB in all) |
| Browser-agent slots | defined, not running |
| Port 3088 | free |
| Disk | 207 GB free |

One reader copy (2 CPUs, 4 GB) fits with room to spare. Two copies (4 CPUs, 8 GB) would make
Docling and the reader together able to claim all 8 CPUs during a busy hour; start with one and
add the second only if the logs show `reason=busy` fallbacks (step 7).

Re-check before starting:

```bash
ssh synapse-sandbox
free -g; uptime; docker stats --no-stream
ss -ltn | grep -c ':3088 '        # must be 0
```

## 1. Deploy key (owner, once)

The repo is private. As for `kb-service`, the sandbox gets its own read-only deploy key:

```bash
ssh synapse-sandbox
ssh-keygen -t ed25519 -N '' -C 'synapse-sandbox web-reader (read-only)' -f ~/.ssh/web_reader_deploy
cat >> ~/.ssh/config <<'EOF'
Host github-web-reader
  HostName github.com
  User git
  IdentityFile ~/.ssh/web_reader_deploy
  IdentitiesOnly yes
EOF
cat ~/.ssh/web_reader_deploy.pub
```

An organisation owner adds that public key to `BdREN-Innovation/web-reader` → Settings → Deploy
keys, **read access only** (deploy keys must be allowed in the organisation, as for kb-service).

## 2. DNS (you)

Cloudflare: an **A record `reader.bdren.ai` → `203.96.189.202`, DNS only** (grey cloud), like
`kb.bdren.ai`. Caddy gets its certificate directly, and the IP allowlist below sees the real
caller. Wait until `dig +short reader.bdren.ai` returns it.

## 3. Clone and configure

```bash
ssh synapse-sandbox
sudo mkdir -p /opt/web-reader && sudo chown bdren:bdren /opt/web-reader
git clone git@github-web-reader:BdREN-Innovation/web-reader.git /opt/web-reader
cd /opt/web-reader
cp .env.example .env && chmod 600 .env
sed -i "s/^READER_TOKEN=.*/READER_TOKEN=$(openssl rand -hex 32)/" .env
cat >> .env <<'EOF'
COMPOSE_FILE=compose.yml:compose.sandbox.yml
READER_CPUS=2
READER_MEMORY=4g
READER_COPIES=1
READER_MAX_ACTIVE=6
READER_MAX_WORKERS=2
EOF
```

Use a new token, not dev's. `READER_MAX_ACTIVE` is the cap for all copies together: 6 for one copy, 5 per copy
for two or more (section 8).

## 4. Deploy

```bash
cd /opt/web-reader
deploy/deploy.sh
```

The script:
- creates the `reader_edge` network and connects `caddy` to it;
- builds the reader image (Jina at the pinned `JINA_REF`; the first build takes about 10 minutes);
- starts the containers and waits until every reader copy is healthy;
- runs `deploy/smoke.sh`: real pages, a PDF, a browser read, the proxy checks, and 10 internal
  addresses that must be refused.

A failed deploy rolls back to the previous commit. Later changes: commit and push to
web-reader, then `deploy/deploy.sh` on the sandbox again. `deploy-history.log` records each run.

Check:

```bash
docker ps --filter label=com.docker.compose.project=web-reader
docker stats --no-stream $(docker ps -q --filter label=com.docker.compose.project=web-reader)
```

## 5. Caddy site

```bash
nano /home/bdren/caddy/Caddyfile     # nano edits in place; other editors break the bind mount
```

Add:

```
# reader.bdren.ai: web reader gateway (/opt/web-reader) for Synapse's webpage_reader tool.
# Prod app server (.213) and the dev server on Imtiaz-VM (.220) only; the gateway also checks
# its bearer token.
reader.bdren.ai {
	@notAllowed not remote_ip 203.96.189.213 203.96.189.220
	respond @notAllowed "Forbidden" 403
	request_body {
		max_size 1MB
	}
	reverse_proxy web-reader-gateway:8080 {
		transport http {
			read_timeout 150s
		}
	}
}
```

```bash
docker exec caddy grep -n "^reader.bdren.ai" /etc/caddy/Caddyfile      # must show the block
docker exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec caddy caddy reload   --config /etc/caddy/Caddyfile --adapter caddyfile
docker logs --since 2m caddy 2>&1 | grep -iE "reader.bdren.ai|certificate obtained|error"
```

If the `grep` finds nothing, the editor replaced the file: run `docker restart caddy` at a quiet
time. Save the block in the Synapse repo as `deploy/caddy/reader.bdren.ai.Caddyfile`, next to
the others.

## 6. Verify from the app servers

```bash
ssh synapse-main      # and again from: ssh Imtiaz-VM
curl -s -o /dev/null -w "%{http_code}\n" https://reader.bdren.ai/healthz          # 200
curl -s -o /dev/null -w "%{http_code}\n" https://reader.bdren.ai/https://example.com   # 401: no token
read -rs T && curl -s -H "Authorization: Bearer $T" -H 'Accept: application/json' \
  https://reader.bdren.ai/https://example.com | head -c 300; echo
```

From any other machine, `curl -I https://reader.bdren.ai/healthz` must return **403**.

## 7. Connect Synapse

The code: `webpage_reader` (branch `feature/webpage-reader-tool`, on bdren-dev first). With
`WEB_READER_URL` unset, production keeps reading pages through Firecrawl only, so the order is:
service first, then settings, then the code.

**Dev (Imtiaz-VM)** moves first, so the sandbox service gets real traffic before production:

```bash
ssh Imtiaz-VM
cd /opt/synapse-dev/shared
cp .env .env.bak-reader-$(date +%Y%m%d%H%M)
nano .env       # WEB_READER_URL=https://reader.bdren.ai   WEB_READER_TOKEN=<new token>
pm2 delete synapse-dev && pm2 start /opt/synapse-dev/current/deploy/dev/ecosystem.config.js && pm2 save
```

Ask the Office Assistant on dev-chat a question that needs a search and two or three pages, then:

```bash
grep -h "\[WebReader\]" /opt/synapse-dev/current/api/logs/debug-$(date -u +%F).log | tail -10
```

Expect `read source=jina outcome=ok` lines and one `batch pages=… ok=…` line per call. On the
sandbox, `docker logs --since 10m web-reader-gateway` shows the reads.

**Production (synapse-main)**, after the code is merged to bdren-prod and deployed:

```bash
ssh synapse-main
cd /opt/synapse
cp .env .env.bak-reader-$(date +%Y%m%d%H%M)
nano .env       # WEB_READER_URL=https://reader.bdren.ai   WEB_READER_TOKEN=<same token>
pm2 reload ecosystem.config.js --update-env
```

Then sync the Office Assistant agents (their tools list now names `webpage_reader`), as the dev
deploy does since a413e3ed6. Until the sync, agents stored with `read_web_page` load the same
tool under its old name.

Optional settings (defaults in brackets): `WEB_READER_MAX_READS` [5 per turn],
`WEB_READER_PARALLEL` [3 pages of one call at once], `WEB_READER_MAX_CHARS` [20000],
`WEB_READER_FALLBACK` [true: Firecrawl reads what the reader can't, when its key is set],
`WEB_READER_IMAGE_MAX_BYTES` [10485760].

**Image downloads.** The same URL and token also serve `/image`. When the user asks for a
picture from a page, `webpage_reader` takes its address in `images` (4 per call, 8 per turn),
saves the original as a chat file the user can open and download (AVIF is saved as WebP), and
shows the model a copy sized for it. Images over 40 million pixels are saved but never decoded
for the model. On the service side, `IMAGE_MAX_ACTIVE` [8] caps downloads at once (503 past it);
keep `IMAGE_MAX_ACTIVE` × `IMAGE_MAX_BYTES` plus about 50 MB under the fetcher's 256 MB limit.
Check after the first use:

```bash
grep -h "\[WebReader\] image" /opt/synapse-dev/current/api/logs/debug-$(date -u +%F).log | tail -5
```

Expect `outcome=ok bytes=… shown=1`.

## 8. Capacity and when to add a copy

Load test on Imtiaz-VM, 2026-12-05: 16 real pages (Wikipedia, news sites, WHO, docs, arXiv),
uncached, each client reading back to back (`load.sh` in the KB entry).

Each copy has 2 CPUs and 4 GB. Past the cap, the gateway turns a read away at once (503), so
extra clients finish quickly and the cap, not the client count, sets how many reads run at once.

| Setup | Reads/min (runs) | p95 | CPU-s per read | Failed reads | Peak memory per copy |
|---|---|---|---|---|---|
| 1 copy, cap 6 | 40-52 (5 runs) | 8-16 s | 1.8-3.0 | 0 | 1.9 GB |
| 2 copies, cap 10 | 80-125 (4 runs) | 7-16 s | 1.3-2.3 | 0 | 1.6 GB |
| 2 copies, cap 12 | 61-95 (2 runs) | 12-23 s | 2.0-3.0 | 3 of 80 | 2.2 GB |
| 3 copies, cap 15 | 113-129 (2 runs) | 15-18 s | 2.3-2.5 | 0 | 2.1 GB |

A first run right after a deploy is slow while each copy starts Chrome (3 copies, 5 clients:
28 reads/min, p95 13 s); the table leaves those runs out.

What it shows:
- **CPU is the limit, not memory.** A read costs about 2 CPU-seconds, so a copy with 2 CPUs
  does about 50 reads a minute, and memory stays under 2.5 GB of its 4 GB.
- **A second copy about doubles throughput; a third adds only 10 to 30%,** with a slower p95,
  though the VM had 10 CPUs to spare. Something shared limits it: the single squid egress
  proxy, or the same 16 sites being read over and over. Two copies is the sweet spot.
- **Keep `READER_MAX_ACTIVE` at 5 per copy** with two or more: at 6 per copy (12 on 4 CPUs),
  reads slowed and 3 of 80 failed.
- **Past the cap, reads are refused at once** (503) and Synapse sends them to Firecrawl
  (`reason=busy`) or tells the model the page can't be read, so users never queue.
- **The browser is not the cost.** Forcing a plain fetch (`x-engine: curl`) saved only 0 to
  15% CPU under load. The cost is turning large pages into text: Wikipedia's Dhaka article takes
  about 7 CPU-seconds for 355,000 characters, of which Synapse keeps 20,000.

How many users: one Office Assistant turn reads 1 to 5 pages; at a typical 3, one copy serves
about 17 reading turns a minute, which covers several hundred active users (most turns read
nothing). Add a second copy (`READER_COPIES=2`, `READER_MAX_ACTIVE=10`) when the Synapse logs
show `reason=busy` on more than a few reads a day; it needs 2 more CPUs and up to 4 GB.

## 9. Monitoring

- Synapse logs one `[WebReader] read source=… outcome=… host=… reason=…` line per page and one
  `[WebReader] batch …` line per call; they reach Loki through `monitoring-alloy-1` on
  synapse-main. Watch the share of `outcome=fallback` and `reason=busy`.
- On the sandbox, `alloy` ships container logs; add the three `web-reader-*` containers to its
  Docker discovery if they don't show up in Grafana.
- `docker stats` on the sandbox: the reader at rest uses about 1 GB per copy and peaks near 2.3 GB
  with 6 reads running. Steady growth after reads end means the memory leak is back
  (`kb/gotchas/jina-reader-self-host.md`); `deploy/smoke.sh` checks the setting that prevents it.

## 10. Roll back

- **Synapse:** remove `WEB_READER_URL` and reload. Every page read goes to Firecrawl again (when
  `FIRECRAWL_API_KEY` is set), exactly as before the reader existed.
- **Service:** `cd /opt/web-reader && git checkout <previous> && deploy/deploy.sh`, or
  `docker compose down` to stop it; Synapse falls back to Firecrawl on its own (`unreachable`).

## 11. After a week

- Retire the copy on Imtiaz-VM (`cd ~/web-reader && docker compose down`) once dev has run on the
  sandbox for a week without trouble.
- Compare `[WebReader]` source counts with last month's Firecrawl scrape credits and record the
  result in the KB.

# Web reader: deploy it on synapse-sandbox at web-reader.bdren.ai and connect Synapse

Today the web reader (`BdREN-Innovation/web-reader`) runs only on Imtiaz-VM (`~/web-reader`, an
rsync copy), and only dev uses it, on `http://127.0.0.1:3088`. Production needs it on a host
that synapse-main can reach. This plan puts it on **synapse-sandbox**, next to Docling, RAG and
the code interpreter, and serves it as **`https://web-reader.bdren.ai`** through the sandbox's Caddy,
exactly the way Docling is served as `kb.bdren.ai`.

Background: [`webpage-reader-tool-plan.md`](webpage-reader-tool-plan.md),
[`web-reader-plan.md`](web-reader-plan.md), `kb/decisions/self-hosted-web-reader.md`,
`kb/decisions/web-reader-image-downloads.md`, `kb/gotchas/jina-reader-self-host.md`.

Hosts:
- **sandbox**: `ssh synapse-sandbox` (203.96.189.202). Caddy, RAG, Docling, interpreter, Langfuse.
- **app**: `ssh synapse-main` (203.96.189.213). Synapse under PM2.
- **vm**: `ssh Imtiaz-VM` (203.96.189.220). Dev server, and the web reader until it is retired (section 13).

## At a glance

| Step | Who | Where | Time |
|---|---|---|---|
| 1. Deploy key | you + a GitHub org owner | sandbox, GitHub | 5 min |
| 2. DNS record | you | Cloudflare | 5 min + propagation |
| 3. Clone and configure | you | sandbox | 5 min |
| 4. Deploy | you | sandbox | ~15 min (first build ~10) |
| 5. Caddy site + certificate | you | sandbox | 5 min |
| 6. Verify | you | synapse-main, Imtiaz-VM, laptop | 5 min |
| 7. Dev on the sandbox reader | you | Imtiaz-VM | 10 min |
| 8. Production | you, after bdren-prod has the code | synapse-main | 10 min |

Steps 1 and 2 can be done together; DNS needs time to spread before step 5.

### How the pieces fit

```
synapse-main (.213) ─┐                       synapse-sandbox (.202)
Imtiaz-VM    (.220) ─┼─ HTTPS ─> Caddy :443 ── reader_edge ──> web-reader-gateway:8080 (token, caps)
everyone else ───────┘  403                                     ├─ reader copies (Chrome, no route out)
                                                                ├─ images (image fetcher)
                                                                └─ egress (squid) ─> public web only
```

Three locks, in order: Cloudflare points the name at the sandbox without proxying it; Caddy lets
in only .213 and .220; the gateway wants the bearer token. Nothing is published on the sandbox's
public address: the gateway's host port stays on `127.0.0.1:3088`, for the deploy's own checks.

## What runs

Four containers from `compose.yml`, plus `compose.sandbox.yml` on the sandbox:

| Container | Role | Limits |
|---|---|---|
| `web-reader-reader-N` | Jina Reader (headless Chrome + text extraction), on an `internal` network with no route out | `READER_CPUS` (2) and `READER_MEMORY` (4g) **per copy**; `READER_COPIES` copies |
| `web-reader-egress` | squid: the only way out. Ports 80/443 to public addresses only; refuses private, loopback, link-local and **203.96.189.0/24** (so nothing can reach the sandbox's own services or the app server) | 256 MB |
| `web-reader-images` | Node image fetcher behind `GET /image?url=&referer=`: fetches one image through egress, asks for JPEG/PNG first, checks its type from the bytes (PNG, JPEG, GIF, WebP, AVIF) and its size (`IMAGE_MAX_BYTES`, 10 MB) | 0.5 CPU, 256 MB |
| `web-reader-gateway` | nginx: the only way in. Bearer token, strips cookies and `X-Proxy-Url`, caps reads (`READER_MAX_ACTIVE`) and image downloads (`IMAGE_MAX_ACTIVE`) at once, 503 past them, spreads reads over the copies | 64 MB |

## Sandbox today (checked read-only, 2026-12-05 09:20 UTC)

| | Value |
|---|---|
| CPUs / memory | 8 vCPU, 31 GB; 22 GB available |
| Load average | 2.3-2.5 |
| Biggest users | Docling (capped 4 CPU / 4 GB, 2.3 GB in use), sandbox-runner (1.2 GB), Langfuse (about 2.9 GB in all) |
| Disk | 206 GB free |
| Port 3088 | free |
| Caddy sites | interpreter, rag, langfuse, langfuse-storage, kb (`.bdren.ai`); no `web-reader` yet |
| Caddy networks | `docling_edge`, `rag_edge`, interpreter and Langfuse networks; no `reader_edge` yet |
| `/opt/web-reader` | does not exist |
| Deploy keys in `~/.ssh` | `kb_service_deploy`, `rag_api_deploy`; none for web-reader |
| DNS `web-reader.bdren.ai` | no record (`kb.bdren.ai` → 203.96.189.202 works) |

One reader copy (2 CPUs, 4 GB) plus the image fetcher (0.5 CPU, 256 MB) fits with room to spare.
Two copies (4 CPUs, 8 GB) would let Docling and the reader together claim all 8 CPUs in a busy
hour; start with one and add the second only on `reason=busy` fallbacks (section 9).

Re-check right before starting:

```bash
ssh synapse-sandbox
free -g; uptime; docker stats --no-stream
ss -ltn | grep -c ':3088 '        # must be 0
```

## 1. Deploy key (you + a GitHub organisation owner, once)

The repo is private. As for `kb-service` and `rag_api`, the sandbox gets its own read-only key:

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
keys → Add, **without** "Allow write access". Check:

```bash
ssh -T github-web-reader      # "Hi BdREN-Innovation/web-reader! You've successfully authenticated…"
```

## 2. DNS and domain (you, Cloudflare)

`bdren.ai` is on Cloudflare. In the dashboard: **bdren.ai → DNS → Records → Add record**:

| Field | Value |
|---|---|
| Type | `A` |
| Name | `web-reader` |
| IPv4 address | `203.96.189.202` |
| Proxy status | **DNS only** (grey cloud) |
| TTL | Auto |

No AAAA record: the sandbox is reached over IPv4, and Caddy's allowlist lists IPv4 addresses.

Why **DNS only**, the same as `kb.bdren.ai`:
- Caddy gets its own Let's Encrypt certificate (HTTP-01 on port 80) only when the name points at
  the sandbox itself.
- With the orange cloud, every request would arrive from a Cloudflare address, so Caddy's
  `remote_ip` allowlist would refuse prod and dev too, and Cloudflare's 100 s timeout would cut
  long page reads.

Wait until the name resolves everywhere that matters:

```bash
dig +short web-reader.bdren.ai @1.1.1.1         # laptop: 203.96.189.202
ssh synapse-sandbox 'dig +short web-reader.bdren.ai'
ssh synapse-main    'dig +short web-reader.bdren.ai'
```

If Cloudflare shows the record but `dig` returns nothing after 10 minutes, check that the record
was saved in the `bdren.ai` zone (not a similarly named one) and that `dig NS bdren.ai` lists
Cloudflare's name servers.

## 3. Clone and configure (sandbox)

```bash
ssh synapse-sandbox
sudo mkdir -p /opt/web-reader && sudo chown bdren:bdren /opt/web-reader
git clone git@github-web-reader:BdREN-Innovation/web-reader.git /opt/web-reader
cd /opt/web-reader
cp .env.example .env && chmod 600 .env
sed -i "s/^READER_TOKEN=.*/READER_TOKEN=$(openssl rand -hex 32)/" .env
sed -i 's/^READER_COPIES=.*/READER_COPIES=1/; s/^READER_MAX_ACTIVE=.*/READER_MAX_ACTIVE=6/' .env
echo 'COMPOSE_FILE=compose.yml:compose.sandbox.yml' >> .env
grep -vE '^(#|$|READER_TOKEN)' .env      # check the settings; never print the token
```

The settings that matter (the rest of `.env.example` stays as it is):

| Setting | Sandbox value | Why |
|---|---|---|
| `READER_TOKEN` | new, 64 hex characters | not dev's: dev switches to this one in step 7 |
| `COMPOSE_FILE` | `compose.yml:compose.sandbox.yml` | joins the gateway to `reader_edge` for Caddy |
| `WEB_READER_BIND` / `WEB_READER_PORT` | `127.0.0.1` / `3088` | host port only for the deploy's checks; Caddy uses the network |
| `READER_COPIES` / `READER_CPUS` / `READER_MEMORY` | 1 / 2 / 4g | section 9 |
| `READER_MAX_ACTIVE` | 6 (one copy); 5 per copy with two or more | section 9 |
| `IMAGE_MAX_ACTIVE` / `IMAGE_MAX_BYTES` | 8 / 10485760 | 8 × 10 MB + 50 MB fits the fetcher's 256 MB |

## 4. Deploy (sandbox)

```bash
cd /opt/web-reader
deploy/deploy.sh
```

The script:
- creates the `reader_edge` network and connects `caddy` to it;
- builds the reader image (Jina at the pinned `JINA_REF`; the first build takes about 10 minutes);
- starts the containers, recreates the gateway and image fetcher, and waits until every reader
  copy and the image fetcher are healthy;
- runs `deploy/smoke.sh`: real pages, a PDF, a browser read, an image download, the proxy checks,
  and the internal addresses that must be refused (for pages and for images).

From the second deploy on, a failed deploy rolls back to the commit that ran before. **The first
deploy has nothing to roll back to** (nor a rerun of the same commit, nor `--local`): the script
stops with the containers as they are. Read the smoke output; if an outside site the smoke test
reads (bdren.net.bd, arXiv, Wikimedia) was down, rerun `deploy/deploy.sh` when it answers;
otherwise `docker compose down`, fix, and deploy again (`reader_edge` and Caddy's link to it stay).
`deploy/history.log` records each run. Later changes: commit and push to web-reader, then
`deploy/deploy.sh` on the sandbox again.

Check:

```bash
docker ps --filter label=com.docker.compose.project=web-reader --format '{{.Names}} {{.Status}}'
docker stats --no-stream $(docker ps -q --filter label=com.docker.compose.project=web-reader)
docker network inspect reader_edge -f '{{range .Containers}}{{.Name}} {{end}}'   # caddy web-reader-gateway
```

## 5. Caddy site and certificate (sandbox)

The block is in the Synapse repo as
[`deploy/caddy/web-reader.bdren.ai.Caddyfile`](../deploy/caddy/web-reader.bdren.ai.Caddyfile). Add it to the
live Caddyfile, after the `kb.bdren.ai` block:

```bash
nano /home/bdren/caddy/Caddyfile     # nano edits in place; other editors break the bind mount
```

```
# web-reader.bdren.ai: web reader gateway (/opt/web-reader) for Synapse's webpage_reader tool.
# Prod app server (.213) and the dev server on Imtiaz-VM (.220) only; the gateway also checks
# its bearer token.
web-reader.bdren.ai {
	@notAllowed not remote_ip 203.96.189.213 203.96.189.220
	respond @notAllowed "Forbidden" 403
	request_body {
		max_size 1MB
	}
	reverse_proxy web-reader-gateway:8080 {
		transport http {
			dial_timeout 10s
			read_timeout 150s
		}
	}
}
```

```bash
docker exec caddy grep -n "^web-reader.bdren.ai" /etc/caddy/Caddyfile      # must show the block
docker exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec caddy caddy reload   --config /etc/caddy/Caddyfile --adapter caddyfile
docker logs --since 2m caddy 2>&1 | grep -iE "web-reader.bdren.ai|certificate obtained|error"
```

Expect `certificate obtained successfully` for `web-reader.bdren.ai` within a minute. If the `grep`
on the container finds nothing, the editor replaced the file: run `docker restart caddy` at a
quiet time. If the certificate fails with a DNS or connection error, DNS has not reached Let's
Encrypt yet (step 2); Caddy retries on its own.

## 6. Verify

From the app servers (both must pass):

```bash
ssh synapse-main      # and again from: ssh Imtiaz-VM
curl -s -o /dev/null -w "%{http_code}\n" https://web-reader.bdren.ai/healthz                  # 200
curl -s -o /dev/null -w "%{http_code}\n" https://web-reader.bdren.ai/https://example.com      # 401: no token
read -rs T          # paste the sandbox READER_TOKEN; stays out of shell history
curl -s -H "Authorization: Bearer $T" -H 'Accept: application/json' \
  https://web-reader.bdren.ai/https://example.com | head -c 300; echo                         # page JSON
curl -s -o /dev/null -w "%{http_code} %{content_type} %{size_download}\n" -H "Authorization: Bearer $T" \
  "https://web-reader.bdren.ai/image?url=https%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2Fcommons%2F4%2F47%2FPNG_transparency_demonstration_1.png"
                                                                                          # 200 image/png …
unset T
```

From the laptop (or any other machine): `curl -sI https://web-reader.bdren.ai/healthz` → **403**, and
`curl -svI https://web-reader.bdren.ai/healthz 2>&1 | grep -i "issuer"` shows Let's Encrypt.

## 7. Dev on the sandbox reader (Imtiaz-VM)

Dev moves first, so the sandbox service gets real traffic before production:

```bash
ssh Imtiaz-VM
cd /opt/synapse-dev/shared
cp .env .env.bak-reader-$(date +%Y%m%d%H%M)
nano .env       # WEB_READER_URL=https://web-reader.bdren.ai   WEB_READER_TOKEN=<sandbox token>
pm2 delete synapse-dev && pm2 start /opt/synapse-dev/current/deploy/dev/ecosystem.config.js && pm2 save
```

On dev-chat.bdren.ai, ask the Office Assistant:
1. a question that needs a search and two or three pages;
2. "download the main photo from <a page> and put it in a one-page Word file".

Then:

```bash
grep -hE "\[WebReader\] (read|batch|image)" /opt/synapse-dev/current/api/logs/debug-$(date -u +%F).log | tail -10
```

Expect `read source=jina outcome=ok`, one `batch pages=… ok=…` per call, and
`image host=… outcome=ok … shown=1`; the Word file must contain the photo. On the sandbox,
`docker logs --since 10m web-reader-gateway | grep 203.96.189.220` lists dev's requests (dev's
address is the last, X-Forwarded-For field; the first is Caddy's container address).

## 8. Production (synapse-main)

Only after `feature/webpage-reader-tool` is merged to bdren-prod and deployed. With
`WEB_READER_URL` unset, production keeps reading pages through Firecrawl only, so the order is:
service first (steps 1-6), then the code, then these settings.

```bash
ssh synapse-main
cd /opt/synapse
cp .env .env.bak-reader-$(date +%Y%m%d%H%M)
nano .env       # WEB_READER_URL=https://web-reader.bdren.ai   WEB_READER_TOKEN=<same sandbox token>
pm2 reload synapse --update-env
```

Then sync the Office Assistant agents (their tools list names `webpage_reader`, and the prompt
says when to download images and use them in documents), as the dev deploy does since a413e3ed6:

```bash
cd /opt/synapse
node config/sync-office-agents.js            # dry run: lists the agents it would update
node config/sync-office-agents.js --apply 2>&1 | tee ~/sync-agents-$(date +%Y%m%d%H%M).log
```

`--apply` updates the existing agents in place and keeps their tenant and access grants. Expect
each Office Assistant agent listed as updated and no `[error]` lines. Until the sync, agents
stored with `read_web_page` load the same tool under its old name. Then repeat the two checks
from step 7 on production, reading the production debug log.

Optional Synapse settings (defaults in brackets): `WEB_READER_MAX_READS` [5 per turn],
`WEB_READER_PARALLEL` [3 pages of one call at once], `WEB_READER_MAX_CHARS` [20000],
`WEB_READER_TIMEOUT_MS` [30000], `WEB_READER_FALLBACK` [true: Firecrawl reads what the reader
can't, when its key is set], `WEB_READER_IMAGE_MAX_BYTES` [10485760].

**Image downloads.** The same URL and token also serve `/image`. When the user asks for a picture
from a page, `webpage_reader` takes its address in `images` (4 per call, 8 per turn), saves it as
a chat file the user can download (AVIF as WebP), and shows the model a copy sized for it; images
over 40 million pixels are saved but never decoded. For assistants with `execute_code`, the image
is also copied to `/mnt/data` at the next code step, so decks and Word files can use it.

## 9. Capacity and when to add a copy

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

## 10. Monitoring

- Synapse logs one `[WebReader] read source=… outcome=… host=… reason=…` line per page, one
  `[WebReader] batch …` line per call and one `[WebReader] image host=… outcome=…` line per image;
  they reach Loki through `monitoring-alloy-1` on synapse-main. Watch the share of
  `outcome=fallback`, `reason=busy` and image `outcome=busy`. Alert on `reason=http_error` with
  `status=502` (the stack is down behind Caddy) or `status=403` (the caller's address is missing
  from the Caddy allowlist), and on `reader unreachable` errors (connection failures, stale token).
- On the sandbox, `alloy` ships container logs; add the four `web-reader-*` containers to its
  Docker discovery if they don't show up in Grafana.
- `docker stats` on the sandbox: the reader at rest uses about 1 GB per copy and peaks near 2.3 GB
  with 6 reads running. Steady growth after reads end means the memory leak is back
  (`kb/gotchas/jina-reader-self-host.md`); `deploy/smoke.sh` checks the setting that prevents it.
- Caddy renews the certificate on its own; `docker logs caddy | grep web-reader.bdren.ai` shows renewals.

## 11. Rotate the token

Only the gateway reads the token, so rotate it without a full deploy:

```bash
ssh synapse-sandbox
cd /opt/web-reader
cp .env .env.bak-token-$(date +%Y%m%d%H%M)
sed -i "s/^READER_TOKEN=.*/READER_TOKEN=$(openssl rand -hex 32)/" .env
docker compose up -d --force-recreate --no-deps gateway
```

Right away, put the new token in `WEB_READER_TOKEN` on synapse-main (`pm2 reload synapse
--update-env`) and Imtiaz-VM (`pm2 delete synapse-dev && pm2 start
/opt/synapse-dev/current/deploy/dev/ecosystem.config.js && pm2 save`). Until both reload, their
reads get 401 and fall back to Firecrawl, and image downloads fail. Then run `deploy/smoke.sh`
on the sandbox. To undo, restore the `.env.bak-token-*` copy and recreate the gateway again.

## 12. Roll back

- **Synapse:** remove `WEB_READER_URL` and reload (`pm2 reload synapse --update-env` on prod). Every page read goes to Firecrawl again (when
  `FIRECRAWL_API_KEY` is set), and image downloads say they are not available.
- **Dev only:** restore `.env.bak-reader-*` on Imtiaz-VM to point dev back at the VM's reader.
- **Service:** `cd /opt/web-reader && deploy/deploy.sh <previous-commit>`, or `docker compose down`
  to stop it. Caddy then answers 502, so Synapse sends page reads to Firecrawl on its own (logged
  as `reason=http_error status=502`) and image downloads fail as `unreachable`.
- **Domain:** delete the Caddy block and reload Caddy; the DNS record can stay.

## 13. After a week

- Retire the copy on Imtiaz-VM (`cd ~/web-reader && docker compose down`) once dev has run on the
  sandbox for a week without trouble.
- Compare `[WebReader]` source counts with last month's Firecrawl scrape credits and record the
  result in the KB.

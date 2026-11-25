# 09 — Grafana and provisioning

## Why

Grafana running from `docker-compose.yml` today stores everything you do in it inside the
`grafana-loki` volume. Delete the volume and every data source and dashboard is gone. Move to
another machine and you start again. Nothing in the repository describes what the dashboards
contain, so nothing reviews them and nothing restores them.

Provisioning fixes that: data sources and dashboards become files in this repo that Grafana reads on
startup. A fresh `docker compose up` yields a working, populated Grafana.

## 1. What Grafana is, in one paragraph

A query and visualisation front end. It stores **no** metrics — every panel issues a query to a
configured data source at render time and throws the result away. This is the fact that explains
most Grafana confusion: a blank panel is almost never a Grafana problem. It is a query returning
nothing, a data source unable to reach its backend, or a time range with no data in it. Grafana's
own SQLite database holds dashboards, users, and data source definitions. Nothing else.

## 2. The compose service

```yaml
# docker-compose.yml
  grafana:
    image: grafana/grafana-enterprise
    container_name: grafana
    restart: unless-stopped
    ports:
      # 5001, not 5000. macOS AirPlay Receiver listens on 5000 and answers with
      # HTTP 403 from a server identifying itself as AirTunes — which looks
      # exactly like a Grafana permissions problem and is not one. §3 covers it.
      - "5001:3000"
    environment:
      # admin/admin forces a password change at first login, which is fine
      # interactively and breaks any automated check. Set it explicitly.
      GF_SECURITY_ADMIN_USER: ${GRAFANA_USER:-admin}
      GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_PASSWORD:-admin}
      # Nobody signs up for your monitoring. Off by default in recent versions;
      # set it anyway so a version bump cannot change the answer.
      GF_USERS_ALLOW_SIGN_UP: "false"
      # Stop Grafana phoning home for version checks and plugin listings. Also
      # makes startup faster and quieter on a machine with no internet.
      GF_ANALYTICS_REPORTING_ENABLED: "false"
      GF_ANALYTICS_CHECK_FOR_UPDATES: "false"
    volumes:
      # Grafana's own database: dashboards you create in the UI, users,
      # preferences. Provisioned files do NOT live here.
      - grafana-loki:/var/lib/grafana
      # Provisioning. Read at startup, and re-read on a schedule. Read-only
      # because Grafana must never write to files this repository owns.
      - ./grafana/provisioning:/etc/grafana/provisioning:ro
      # Dashboard JSON, referenced by the provider in §5.
      - ./grafana/dashboards:/var/lib/grafana/dashboards:ro
    depends_on:
      - prometheus
```

> The volume is named `grafana-loki` and holds Grafana's SQLite database, not Loki data. It is a
> misleading name inherited from the initial setup. Renaming it means recreating the volume and
> losing any dashboard built in the UI, so it is left alone here — but if you have nothing to lose
> yet, rename it to `grafana-data` now rather than being confused by it for a year.

## 3. The three addresses, again

This bites hardest in Grafana because two of the three appear within a minute of each other.

| You are… | Target | Address | Why |
|---|---|---|---|
| In a browser | Grafana | `http://localhost:5001` | Published host port |
| In a browser | Prometheus | `http://localhost:9000` | Published host port |
| **Grafana, configuring a data source** | Prometheus | `http://prometheus:9090` | Container to container: service name, container port |

The data source URL is fetched by the **Grafana container**, not your browser. Entering
`http://localhost:9000` there makes Grafana look for Prometheus inside its own container, and the
error is `dial tcp 127.0.0.1:9000: connect: connection refused` — the same failure as chapter 02 §4,
from a different direction. The published port 9000 is irrelevant inside the network; the container
port 9090 is what answers.

### The AirPlay collision

Grafana was originally published on host port 5000 and returned `403 Forbidden` to everything, with
`Server: AirTunes/980.77.5` in the response headers. Grafana was running correctly the whole time —
macOS's AirPlay Receiver holds port 5000 and answered first.

Worth knowing as a class of problem: a 403 from a service that should not produce one, or any
response whose `Server` header names something you did not deploy, means you are talking to
something else. Check before debugging the application:

```bash
curl -s -i http://127.0.0.1:5000/ | head -3
lsof -nP -iTCP:5000 -sTCP:LISTEN
```

The alternative to remapping is System Settings → General → AirDrop & Handoff → AirPlay Receiver →
off. Remapping to 5001 is the better habit: it does not depend on a system setting that a macOS
update can quietly restore.

## 4. Provisioning the data source

```yaml
# grafana/provisioning/datasources/prometheus.yml
apiVersion: 1

# Declarative and idempotent: Grafana reconciles to this on every startup.
# A data source listed here cannot be edited in the UI — the form is read-only,
# which is the intended outcome. One file, reviewed in a pull request, is the
# definition.
datasources:
  - name: Prometheus
    type: prometheus
    # `uid` is referenced by every dashboard panel. Set it EXPLICITLY and never
    # change it: an auto-generated uid differs per machine, so a dashboard
    # exported from your laptop renders "Datasource <uid> not found" on anyone
    # else's. This single line is the most common cause of a shared dashboard
    # not working.
    #
    # NAMESPACE it — not the bare string `prometheus`. A uid that equals another
    # datasource's NAME is ambiguous, and Grafana can resolve a panel reference
    # to that other datasource instead. The panel still renders; it just queries
    # the wrong server and reports "No data". §8 has the full symptom.
    uid: openform-prometheus
    access: proxy
    # Container to container. See §3.
    url: http://prometheus:9090
    # Makes this the default for new panels and for any dashboard that omits a
    # datasource. With one data source it costs nothing; with several it decides
    # which one a careless panel queries.
    isDefault: true
    # Lets a later `docker compose up` update this definition rather than
    # refusing because the name already exists.
    editable: false
    jsonData:
      # MUST match prometheus.yml's global scrape_interval. Grafana uses it to
      # compute $__rate_interval (chapter 10 §4); a wrong value here produces
      # rate windows too short for the data and panels that mysteriously gap.
      timeInterval: "15s"
      # Fail a panel query rather than hanging a dashboard on a slow query.
      queryTimeout: "60s"
      httpMethod: POST
```

## 5. Provisioning dashboards

Two parts: a **provider** that tells Grafana where to look, and the dashboard JSON itself.

```yaml
# grafana/provisioning/dashboards/default.yml
apiVersion: 1

providers:
  - name: 'open-form'
    orgId: 1
    # The folder they appear in inside Grafana's UI. Created if absent.
    folder: 'OpenForms'
    type: file
    # Deleting a JSON file deletes the dashboard from Grafana. Set true and
    # Grafana keeps orphans around after you remove the file, which is how you
    # end up with two dashboards of the same name and no idea which is live.
    disableDeletion: false
    # Re-read the directory this often. Edit JSON, wait ten seconds, refresh —
    # no restart. This is the loop that makes dashboard-as-code bearable.
    updateIntervalSeconds: 10
    # Allow edits in the UI. The edits are NOT saved back to the file and are
    # overwritten on the next reload — see the warning below.
    allowUiUpdates: true
    options:
      path: /var/lib/grafana/dashboards
      # Mirror subdirectories as Grafana folders rather than flattening them.
      foldersFromFilesStructure: true
```

> **`allowUiUpdates: true` is a trap worth understanding.** It permits editing a provisioned
> dashboard in the UI, and those edits survive until the next provisioning reload — ten seconds, by
> the setting above — at which point they are silently discarded. The workflow that actually works
> is: edit in the UI, **export the JSON**, write it to the file. Chapter 10 §6 covers the export.
> Set it to `false` once your dashboards are settled, and the UI shows them as read-only, which is
> honest.

## 6. Repository layout

```
grafana/
├── provisioning/
│   ├── datasources/
│   │   └── prometheus.yml      # §4 — and loki.yml, added in chapter 11
│   └── dashboards/
│       └── default.yml         # §5 — the provider
└── dashboards/
    ├── api-red.json            # chapter 10
    ├── runtime.json            # chapter 07 §6
    └── postgres.json           # chapter 08 §3
```

Provisioning files are configuration; dashboard JSON is content. Keeping them in separate trees is
what lets the provider mount one read-only directory and watch another.

## 7. Changing a uid, and the collision that makes you want to

Two related traps, both of which cost an afternoon here.

**A bare uid can be resolved by name.** With a datasource whose uid is literally `prometheus`, any
*other* datasource in the same Grafana named `prometheus` makes every panel reference ambiguous.
Grafana may bind the panel to the other one — and the failure is maximally confusing: the dashboard
loads, the layout is perfect, the variables populate, and every panel reads "No data" with a plugin
error naming a URL you never configured. The fix is to namespace the uid, as §4 now does.

Diagnose it from the Grafana log rather than the UI, which does not show which datasource a panel
actually bound to:

```bash
docker logs grafana --since 2m 2>&1 | grep -E 'Partial data response|statusSource=downstream'
# Look at dsUid= and dsName= against the referer= URL. If the referer is your
# dashboard and dsUid is a random string rather than the uid you pinned, this is
# the collision.
```

**Provisioning cannot change a uid in place.** Grafana matches the existing record by *name*, finds
a different uid, and fails the whole provisioning module with
`Datasource provisioning error: data source not found` — which also stops **dashboard** provisioning,
so the symptom is much broader than one datasource. Delete first:

```yaml
# grafana/provisioning/datasources/prometheus.yml
# Runs before the `datasources:` block below, so the insert lands cleanly.
# Deleting a provisioned datasource loses nothing — this file is its definition.
deleteDatasources:
  - name: Prometheus
    orgId: 1
```

## 8. What provisioning cannot do

Set expectations, so you do not go looking for a feature that is not there:

- **It is one-way.** Grafana reads files; it never writes them. There is no "save to disk" button,
  and §5's warning is a direct consequence.
- **Alert rules are separate.** Grafana has its own alerting engine with its own provisioning
  directory. This series uses Prometheus rules plus Alertmanager (chapter 12) instead — the rules
  live beside the metrics, `promtool` can check them, and they work identically whether Grafana is
  running or not.
- **Secrets are plain text.** A data source needing a password puts it in `secureJsonData`, which is
  encrypted *in Grafana's database* but plain text in your file. Use `${ENV_VAR}` interpolation and
  keep the value in `.env`, which `00-prerequisites.md` already excludes from git.

## Verify

```bash
# 1. Both YAML files parse before Grafana sees them. macOS ships ruby with a
#    YAML parser; python3 here has no pyyaml, so use ruby rather than pip
ruby -ryaml -e 'ARGV.each { |f| YAML.load_file(f) }; puts "ok"' \
  grafana/provisioning/datasources/prometheus.yml grafana/provisioning/dashboards/default.yml
# expected: ok

docker compose up -d grafana

# 2. Grafana is actually answering — not AirTunes, not nothing
curl -s localhost:5001/api/health | jq
# expected: {"database":"ok","version":"13.3.1",...}
# A 403 with Server: AirTunes means you are on port 5000 — see §3

# 3. Provisioning errors surface only in the log, never in the UI
docker logs grafana 2>&1 | grep -iE 'provisioning|datasource' | tail -10
# expected: no "error" lines. A malformed file is skipped silently from the
#           browser's point of view

# 4. The data source exists with the uid you pinned
curl -s -u "${GRAFANA_USER:-admin}:${GRAFANA_PASSWORD:-admin}" localhost:5001/api/datasources | jq -r '.[] | "\(.name) \(.uid) \(.url)"'
# expected: Prometheus prometheus http://prometheus:9090
# A random uid here means yours was not applied — dashboards will not resolve it

# 5. Grafana can actually reach Prometheus. This is the real test, and the one
#    that catches the localhost mistake from §3
curl -s -u "${GRAFANA_USER:-admin}:${GRAFANA_PASSWORD:-admin}" -X POST localhost:5001/api/datasources/uid/prometheus/health | jq
# expected: {"status":"OK","message":"Successfully queried the Prometheus API."}

# 6. Query Prometheus THROUGH Grafana's proxy, end to end
curl -s -u "${GRAFANA_USER:-admin}:${GRAFANA_PASSWORD:-admin}" \
  "localhost:5001/api/datasources/proxy/uid/prometheus/api/v1/query?query=up" | jq -r '.data.result[] | .metric.job'
# expected: your job names. This proves browser -> Grafana -> Prometheus works

# 7. The provisioned folder appears
curl -s -u "${GRAFANA_USER:-admin}:${GRAFANA_PASSWORD:-admin}" localhost:5001/api/folders | jq -r '.[].title'
# expected: OpenForms, once chapter 10 has put a JSON file in the directory
```

Step 5 is the one that matters. It isolates "can Grafana reach Prometheus" from "is my query right",
and those two failures are indistinguishable in a dashboard panel.

## If you skip this

Your dashboards exist only inside a Docker volume. The first `docker compose down -v`, disk failure,
or move to a new machine erases a day of panel-building with no record of what was there. And
because an unpinned data source `uid` differs per installation, the dashboard you eventually export
to share will render "Datasource not found" for everyone but you.

---

Previous: [08 — Exporters](./08-exporters.md) · Next: [10 — Building dashboards](./10-dashboards.md)

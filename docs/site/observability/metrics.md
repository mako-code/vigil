---
title: Metrics
---

# Metrics

Core can serve what it knows about your fleet in Prometheus's text format at `GET /metrics`: each server's connection, CPU, memory, disk and load, containers by state, resources by state, open alerts, and Core's own process. A scrape reads what Core already holds; it never reaches an agent.

## Turning it on

`/metrics` is off (it answers 404) until you give Core a token of at least 24 characters, in `VIGIL_METRICS_TOKEN` or the file `VIGIL_METRICS_TOKEN_FILE` names. A shorter one stops Core at start.

```sh
openssl rand -hex 32 > metrics-token.txt
```

```yaml
    environment:
      VIGIL_METRICS_TOKEN_FILE: /run/secrets/metrics_token
```

Then scrape it with the token as a bearer:

```yaml
# prometheus.yml
scrape_configs:
  - job_name: vigil
    scheme: https
    static_configs:
      - targets: ["vigil.example.com"]
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/vigil-token
```

```sh
curl -H "Authorization: Bearer $(cat metrics-token.txt)" https://vigil.example.com/metrics
```

Any other request gets 401. An address that sends too many wrong tokens (five by default, the lockout of Settings › Security policy) is slowed down as wrong passwords are (429).

## What it serves

| Metric | Labels | |
|---|---|---|
| `vigil_build_info` | `version` | always 1 |
| `vigil_server_up` | `server` | 1 when connected |
| `vigil_server_cpu_percent` | `server` | |
| `vigil_server_memory_used_bytes`, `vigil_server_memory_total_bytes` | `server` | |
| `vigil_server_disk_used_bytes`, `vigil_server_disk_total_bytes` | `server`, `mount` | |
| `vigil_server_load1`, `vigil_server_load5`, `vigil_server_load15` | `server` | load averages |
| `vigil_containers` | `server`, `state` | containers by state |
| `vigil_resources` | `type`, `state` | resources by type and state |
| `vigil_alerts_open` | `level` | open alerts by level |
| `vigil_alerts_open_by_type` | `type` | open alerts by type |
| `process_cpu_seconds_total`, `process_resident_memory_bytes`, `process_heap_used_bytes`, `process_start_time_seconds` | | Core's own process |

Server figures are only for connected servers.

## Some queries

```text
# a server Vigil cannot reach
vigil_server_up == 0

# disks over 90%
vigil_server_disk_used_bytes / vigil_server_disk_total_bytes > 0.9

# apps that are not running
sum by (state) (vigil_resources{type="App", state!="Running"})

# any Critical alert open
vigil_alerts_open{level="Critical"} > 0
```

## Related

- [Alerts and notification channels](./alerts): Vigil's own alerting, with no Prometheus needed.
- [Hardening › Metrics](/security/hardening#metrics)

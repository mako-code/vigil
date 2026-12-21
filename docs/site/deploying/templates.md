---
title: Templates
---

# Templates

Under **Deploy an app** › **A template**, choose a built-in template, an app marked as a template, or a template from a source an admin added.

Select **Edit Compose file** to customize a built-in template or a saved app. The service preview follows your edits.
Switching templates keeps your edits for each one while the wizard stays open. **Restore original** discards the edits to the selected file.
Templates from an external source open in the editor for review. Read the file and its defaults before continuing.

## Vigil's templates

Eight come with Vigil: **Nginx**, **PostgreSQL**, **Redis**, **Uptime Kuma**, **Prometheus and Grafana**, **Gitea**, **n8n** and **Whoami**. Their data services and dashboards publish on `127.0.0.1` (the server only) until you change it, and Redis and Grafana ask for a password.

## Your own apps as templates

Turn on **Template** in an app's settings, set `template: true` in a blueprint, or call `UpdateResourceDetails`.
The new app starts with a copy of the Compose file. Set its variables in the **Environment variables** step.
The source app keeps its original file and its own environment. A template app is left out of your lists' counts.

API clients can filter `ListAppTemplates` with `sources`. For example, `{"sources":["library","remote"]}`
returns the built-in templates and the external catalogue. Omit the filter to include saved apps too.
Use `GetAppTemplate` with a template ID to read its file.

```yaml
kind: App
name: node-service
template: true
config:
  compose: |
    services:
      app:
        image: ${IMAGE:-ghcr.io/acme/app:latest}
        restart: unless-stopped
        environment:
          PORT: 3000
```

## Template sources

An admin can add more templates from **Settings › Template sources** (an admin finds a link to it under the templates in Deploy an app): the address of a JSON document in Vigil's format. Core reads it when it is added, once a day after that, and on **Read it again** (press the source's row to open it). Its templates show in Deploy an app under the source's name, marked with its host.

```json
{
  "vigil_templates": 1,
  "name": "Acme",
  "templates": [
    {
      "id": "whoami",
      "name": "Whoami",
      "description": "Answers with the request it sees.",
      "category": "Web",
      "icon": "globe",
      "compose": "services:\n  web:\n    image: traefik/whoami:v1.11\n    ports:\n      - \"${PORT:-8000}:80\"\n",
      "env": "PORT=8000",
      "docs": "https://example.com/whoami"
    },
    {
      "id": "uptime",
      "name": "Uptime board",
      "category": "Watch",
      "compose_url": "https://example.com/templates/uptime/compose.yaml"
    }
  ]
}
```

| Field | | |
|---|---|---|
| `vigil_templates` | required | `1`, the format's version |
| `name` | optional | the source's name in the wizard (its host otherwise); at most 80 characters |
| `templates` | required | at most 200 |
| `templates[].id` | required | letters, digits, `.`, `_`, `-`; at most 64; once per source |
| `templates[].name` | required | at most 80 characters |
| `templates[].description`, `category` | optional | at most 500 and 40 characters |
| `templates[].icon` | optional | a Vigil icon name (`globe`, `bolt`…); anything else shows the app icon |
| `templates[].compose` or `compose_url` | one of them | the compose file's text, or an https address of it; at most 256 KiB |
| `templates[].env` | optional | `KEY=value` lines: defaults for the variables the compose file reads |
| `templates[].docs` | optional | an http(s) link, shown beside the compose file |

A template that does not fit is left out and counted (Settings says how many, and why); the rest are kept.

### How Core reads a source

- **https only, to public addresses.** The document, each `compose_url` and every redirect (at most 3) must be public: loopback, private, shared, link-local and cloud metadata addresses are refused. To allow a host on your network, name its `host:port` in `VIGIL_TEMPLATE_SOURCE_ALLOW`; it may then be private and plain http. The list holds for every source an admin adds, not one in particular, so name only hosts that serve templates.
- **At most 2 MiB** for the document (256 KiB for a compose file) and 10 seconds per read; the answer must be JSON.
- **Admins only** add, refresh and remove sources. Everyone who may create apps sees their templates.

::: warning A source's compose file is someone else's
Read it before you deploy it. Deploy an app puts it in the editor with where it came from and the values its `env` sets, and goes on only once you say you have read them. What deploys is the text as it stands in the editor then.
:::

## Related

- [Apps](./apps)
- [Workflows › Starting points](/automation/workflows#starting-points): starting points for workflows.

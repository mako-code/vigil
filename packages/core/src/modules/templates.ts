/**
 * A small library of apps people deploy first, each a compose file that runs as written, with its variables
 * declared so the wizard asks for them. Icons are Vigil glyph names.
 */
export interface AppTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  de: { name?: string; description: string; category: string };
  icon: string;
  compose: string;
  env?: string;
  docs?: string;
}

export const TEMPLATES: AppTemplate[] = [
  {
    id: 'nginx',
    name: 'Nginx',
    description: 'A web server for static files, with the files in a named volume.',
    category: 'Web',
    de: { category: 'Web', description: 'Webserver für statische Dateien. Die Dateien liegen in einem benannten Volume.' },
    icon: 'globe',
    compose: `services:
  web:
    image: nginx:1.29-alpine
    restart: unless-stopped
    ports:
      - "\${PORT:-8080}:80"
    volumes:
      - html:/usr/share/nginx/html:ro
volumes:
  html: {}
`,
  },
  {
    id: 'postgres',
    name: 'PostgreSQL',
    description: 'A database with its data kept in a named volume and a health check.',
    category: 'Databases',
    de: { category: 'Datenbanken', description: 'Datenbank mit Zustandsprüfung und einem benannten Volume für die Daten.' },
    icon: 'v-volume',
    compose: `services:
  db:
    image: postgres:18-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: \${POSTGRES_USER:-app}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?set a password}
      POSTGRES_DB: \${POSTGRES_DB:-app}
    ports:
      - "\${PORT:-5432}:5432"
    volumes:
      - data:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER:-app}"]
      interval: 10s
      timeout: 5s
      retries: 5
volumes:
  data: {}
`,
  },
  {
    id: 'redis',
    name: 'Redis',
    description: 'An in-memory store with append-only persistence, behind a password, on this server only unless you open it.',
    category: 'Databases',
    de: {
      category: 'Datenbanken',
      description: 'Speicher mit Passwort und Append-only-Protokoll. Standardmäßig nur auf diesem Server erreichbar.',
    },
    icon: 'bolt',
    // Redis's image runs with protected mode off, bound everywhere and with no password: the template asks for one,
    // and publishes on the server's loopback unless REDIS_BIND says otherwise (0.0.0.0 to open it)
    compose: `services:
  redis:
    image: redis:8-alpine
    restart: unless-stopped
    environment:
      REDIS_PASSWORD: \${REDIS_PASSWORD:?set a password}
    command: ["sh", "-c", 'exec redis-server --appendonly yes --requirepass "$$REDIS_PASSWORD"']
    ports:
      - "\${REDIS_BIND:-127.0.0.1}:\${PORT:-6379}:6379"
    volumes:
      - data:/data
volumes:
  data: {}
`,
  },
  {
    id: 'uptime-kuma',
    name: 'Uptime Kuma',
    description: 'Status pages and uptime checks with notifications.',
    category: 'Monitoring',
    de: { category: 'Monitoring', description: 'Zeigt den Status deiner Dienste und meldet Ausfälle.' },
    icon: 'v-activity',
    compose: `services:
  kuma:
    image: louislam/uptime-kuma:2
    restart: unless-stopped
    ports:
      # set up by whoever opens it first: on this server only unless KUMA_BIND opens it
      - "\${KUMA_BIND:-127.0.0.1}:\${PORT:-3001}:3001"
    volumes:
      - data:/app/data
volumes:
  data: {}
`,
  },
  {
    id: 'grafana-prometheus',
    name: 'Prometheus and Grafana',
    description: 'Metrics scraped by Prometheus, drawn by Grafana. Vigil serves its own at /metrics once VIGIL_METRICS_TOKEN is set.',
    category: 'Monitoring',
    de: {
      category: 'Monitoring',
      description:
        'Prometheus erfasst die Messwerte, Grafana zeigt sie an. Mit VIGIL_METRICS_TOKEN stellt Vigil eigene Messwerte unter /metrics bereit.',
      name: 'Prometheus und Grafana',
    },
    icon: 'chart',
    compose: `services:
  prometheus:
    image: prom/prometheus:v3.7.3
    restart: unless-stopped
    ports:
      # Prometheus has no sign-in: on this server only unless PROMETHEUS_BIND opens it
      - "\${PROMETHEUS_BIND:-127.0.0.1}:\${PROMETHEUS_PORT:-9090}:9090"
    volumes:
      - prometheus:/prometheus
  grafana:
    image: grafana/grafana:12.2.1
    restart: unless-stopped
    environment:
      GF_SECURITY_ADMIN_PASSWORD: \${GRAFANA_PASSWORD:?set a password}
    ports:
      - "\${GRAFANA_PORT:-3000}:3000"
    volumes:
      - grafana:/var/lib/grafana
    depends_on: [prometheus]
volumes:
  prometheus: {}
  grafana: {}
`,
  },
  {
    id: 'gitea',
    name: 'Gitea',
    description: 'Git hosting with its own SQLite database.',
    category: 'Development',
    de: { category: 'Entwicklung', description: 'Git-Hosting mit eigener SQLite-Datenbank.' },
    icon: 'v-repo',
    compose: `services:
  gitea:
    image: gitea/gitea:1.25
    restart: unless-stopped
    environment:
      USER_UID: "1000"
      USER_GID: "1000"
    ports:
      - "\${HTTP_PORT:-3000}:3000"
      - "\${SSH_PORT:-2222}:22"
    volumes:
      - data:/data
volumes:
  data: {}
`,
  },
  {
    id: 'n8n',
    name: 'n8n',
    description: 'Workflow automation with a visual editor.',
    category: 'Automation',
    de: { category: 'Automatisierung', description: 'Workflows in einem visuellen Editor automatisieren.' },
    icon: 'v-workflow',
    compose: `services:
  n8n:
    image: n8nio/n8n:1.120.0
    restart: unless-stopped
    environment:
      N8N_HOST: \${N8N_HOST:-localhost}
      N8N_SECURE_COOKIE: "false"
      GENERIC_TIMEZONE: \${TZ:-UTC}
    ports:
      - "\${PORT:-5678}:5678"
    volumes:
      - data:/home/node/.n8n
volumes:
  data: {}
`,
  },
  {
    id: 'whoami',
    name: 'Whoami',
    description: 'A tiny service that echoes each request so you can check the route to your app.',
    category: 'Web',
    de: {
      category: 'Web',
      description: 'Ein kleiner Dienst, der die empfangene Anfrage zurückgibt. Damit kannst du den Weg zur App prüfen.',
    },
    icon: 'v-vigil',
    compose: `services:
  whoami:
    image: traefik/whoami:v1.11
    restart: unless-stopped
    ports:
      - "\${PORT:-8000}:80"
`,
  },
];

/**
 * Images people run first as a single deployment, each with what it needs to start: the ports it serves (and the
 * host port to offer), the variables it asks for (a password is a secret, and required), and the folders it keeps
 * its data in (a named volume each, `<deployment>-<name>`). The New deployment flow offers them as quick picks.
 *
 * Docker publishes a port on every address of the host, past its firewall. Data services and
 * dashboards are offered on 127.0.0.1 (`bind`), and each asks for a password it cannot start without (Redis takes
 * it as `--requirepass`, Grafana as its admin's), as their app templates do. The flow says which ports are public.
 */
export interface PopularImage {
  id: string;
  /** the reference without a tag: `nginx`, `grafana/grafana` */
  image: string;
  tag: string;
  name: string;
  description: string;
  category: string;
  de: { description: string };
  /** a Vigil glyph name */
  icon: string;
  /** `bind`: the host address it is published on (127.0.0.1: this server only); none is every address */
  ports: { container: number; host: number; protocol?: 'tcp' | 'udp'; bind?: string }[];
  env: { key: string; value?: string; secret?: boolean; required?: boolean }[];
  volumes: { name: string; target: string }[];
  /** the container's command, when it needs one to use what it is given (Redis's password) */
  command?: string;
}

export const POPULAR_IMAGES: PopularImage[] = [
  {
    id: 'nginx',
    image: 'nginx',
    tag: '1.29-alpine',
    name: 'Nginx',
    description: 'Web server and reverse proxy.',
    category: 'Web',
    de: { description: 'Webserver und Reverse Proxy.' },
    icon: 'globe',
    ports: [{ container: 80, host: 8080 }],
    env: [],
    volumes: [],
  },
  {
    id: 'caddy',
    image: 'caddy',
    tag: '2-alpine',
    name: 'Caddy',
    description: 'Web server with automatic HTTPS.',
    category: 'Web',
    de: { description: 'Webserver mit automatischem HTTPS.' },
    icon: 'globe',
    ports: [
      { container: 80, host: 80 },
      { container: 443, host: 443 },
    ],
    env: [],
    volumes: [{ name: 'data', target: '/data' }],
  },
  {
    id: 'postgres',
    image: 'postgres',
    tag: '18-alpine',
    name: 'Postgres',
    description: 'Relational database.',
    category: 'Data',
    de: { description: 'Relationale Datenbank.' },
    icon: 'v-volume',
    ports: [{ container: 5432, host: 5432, bind: '127.0.0.1' }],
    env: [
      { key: 'POSTGRES_PASSWORD', secret: true, required: true },
      { key: 'POSTGRES_USER', value: 'postgres' },
    ],
    volumes: [{ name: 'data', target: '/var/lib/postgresql' }],
  },
  {
    id: 'redis',
    image: 'redis',
    tag: '8-alpine',
    name: 'Redis',
    description: 'In-memory store and cache.',
    category: 'Data',
    de: { description: 'In-Memory-Speicher und Cache.' },
    icon: 'bolt',
    // the image runs with protected mode off, bound to every address and no password: it gets one
    ports: [{ container: 6379, host: 6379, bind: '127.0.0.1' }],
    env: [{ key: 'REDIS_PASSWORD', secret: true, required: true }],
    volumes: [{ name: 'data', target: '/data' }],
    command: `sh -c 'exec redis-server --appendonly yes --requirepass "$REDIS_PASSWORD"'`,
  },
  {
    id: 'mariadb',
    image: 'mariadb',
    tag: '11',
    name: 'MariaDB',
    description: 'MySQL-compatible database.',
    category: 'Data',
    de: { description: 'MySQL-kompatible Datenbank.' },
    icon: 'v-volume',
    ports: [{ container: 3306, host: 3306, bind: '127.0.0.1' }],
    env: [{ key: 'MARIADB_ROOT_PASSWORD', secret: true, required: true }],
    volumes: [{ name: 'data', target: '/var/lib/mysql' }],
  },
  {
    id: 'uptime-kuma',
    image: 'louislam/uptime-kuma',
    tag: '2',
    name: 'Uptime Kuma',
    description: 'Uptime checks with a status page.',
    category: 'Watch',
    de: { description: 'Prüft die Erreichbarkeit und zeigt den Status an.' },
    icon: 'v-activity',
    ports: [{ container: 3001, host: 3001, bind: '127.0.0.1' }],
    env: [],
    volumes: [{ name: 'data', target: '/app/data' }],
  },
  {
    id: 'grafana',
    image: 'grafana/grafana',
    tag: '12.2.1',
    name: 'Grafana',
    description: 'Dashboards for metrics and logs.',
    category: 'Watch',
    de: { description: 'Dashboards für Messwerte und Logs.' },
    icon: 'chart',
    // admin/admin otherwise, for whoever reaches it first
    ports: [{ container: 3000, host: 3000, bind: '127.0.0.1' }],
    env: [{ key: 'GF_SECURITY_ADMIN_PASSWORD', secret: true, required: true }],
    volumes: [{ name: 'data', target: '/var/lib/grafana' }],
  },
  {
    id: 'whoami',
    image: 'traefik/whoami',
    tag: 'v1.11',
    name: 'Whoami',
    description: 'Echoes each request so you can check the route to your app.',
    category: 'Web',
    de: { description: 'Gibt die empfangene Anfrage zurück. Damit kannst du den Weg zur App prüfen.' },
    icon: 'v-vigil',
    ports: [{ container: 80, host: 8000 }],
    env: [],
    volumes: [],
  },
];

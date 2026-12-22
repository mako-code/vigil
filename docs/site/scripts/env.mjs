// Every environment variable Vigil reads, by program, with its default and meaning, as the code has them
// (packages/core/src/config.ts, agent/internal/config/config.go, packages/cli/src/main.ts and the modules that read one
// directly). gen.mjs writes the Configuration page from this list; check.mjs scans the source for every VIGIL_ name
// and fails on one this list lacks (INTERNAL lists the ones Vigil sets for itself or only tests use).
//
// `secret: true` marks a setting that also reads from a file: VIGIL_<NAME>_FILE=/run/secrets/… (trimmed).

export const GROUPS = [
  {
    id: 'core',
    title: 'Core',
    intro: "Core reads these at start. Set them in its container's environment (compose.yaml) or the shell that runs it.",
    sections: [
      {
        title: 'Address and storage',
        vars: [
          ['VIGIL_PORT', '8460', 'The port Core listens on, for the web app, the API, webhooks and agents.'],
          ['VIGIL_BIND', '0.0.0.0', 'The address Core listens on. Defaults to 127.0.0.1 with Tailscale Serve enabled.'],
          [
            'VIGIL_TAILSCALE_SERVE',
            'off',
            'An HTTPS port (usually 443) for [Tailscale Serve](/start/installation#tailscale) on the host: Core starts Serve and trusts loopback as a proxy, so it sees each device’s address. Use `sidecar` with the Tailscale Compose file. Both keep Vigil sign-in.',
          ],
          [
            'VIGIL_PUBLIC_URL',
            'http://localhost:<port>',
            "The address people, git hosts and agents reach Core at. Webhook addresses, sign-in redirects, passkeys and the GitHub App are built from it. Set it to your https address in production, with its `https://`: an address without one is taken as `http://`, and Core's log and **Settings › Diagnostics** say so. CI trust needs it set: it is the audience a CI job's token must carry.",
          ],
          [
            'VIGIL_CI_AUDIENCE',
            '`VIGIL_PUBLIC_URL`, when that is set',
            "The audience a CI job's token must carry for CI trust, when it is not the public URL. With neither set, no CI trust rule is saved and no token is taken.",
          ],
          [
            'VIGIL_DATA_DIR',
            './data (/var/lib/vigil in the image)',
            "Where Core keeps its database, keys, backups, apps' folders and git checkouts. Mount it at the same path inside and outside Core's container.",
          ],
          ['VIGIL_WEB_DIR', 'packages/web/dist', 'The built web app Core serves.'],
          ['VIGIL_DOCS_DIR', 'docs/site/.vitepress/dist', 'The built documentation Core serves at /docs.'],
          ['VIGIL_TITLE', 'Vigil', "The name in the browser tab, the sign-in page and the window's corner."],
          [
            'VIGIL_LOGO_URL',
            'none',
            "The logo on sign-in and in the sidebar. Use an HTTPS URL, a `data:image/` URL or a path on Core. If the image cannot load, Vigil shows its own mark. An HTTPS URL's host is added to the page's [Content-Security-Policy](/security/hardening#content-security-policy) as a host images may come from.",
          ],
          [
            'VIGIL_TIMEZONE',
            "TZ, else the host's",
            'The timezone schedules and maintenance windows use when they name none, by name (`Europe/Berlin`).',
          ],
          [
            'VIGIL_DEFAULT_LANGUAGE',
            'en',
            "Core's default language (en or de) until an admin sets one on Settings › Core: what notification channels with no language of their own write in, and what the web app speaks to a browser whose languages it does not speak. See [Language](/start/language).",
          ],
          [
            'VIGIL_LOCAL_AGENT',
            'true',
            "Run an agent for Core's own host, so Core manages its own Docker with no extra container. Core starts the agent program as a child, talks to it over a private socket and restarts it when it stops. The agent gets Core's environment without Vigil's own settings and without a cloud's credentials (`AWS_*`, `AZURE_*`, `GOOGLE_*` and the like, `GITHUB_TOKEN`): what an app's commands run with on that host never includes them.",
          ],
          [
            'VIGIL_AGENT_BIN',
            'agent/bin/vigil-agent in a checkout, else /usr/local/bin/vigil-agent, else on PATH',
            'The agent program Core runs for its own host.',
          ],
          ['VIGIL_LOCAL_SERVER_NAME', 'local', "The name of the server Core's own agent is."],
        ],
      },
      {
        title: 'Sign-in and accounts',
        vars: [
          [
            'VIGIL_INIT_ADMIN_USERNAME',
            'none',
            'With VIGIL_INIT_ADMIN_PASSWORD, the first admin Core makes at start when it has no users yet. Unset, Core makes `admin` with a random password in `<data dir>/initial-admin-password`, to be changed at the first sign-in.',
          ],
          ['VIGIL_INIT_ADMIN_PASSWORD', 'none', "The first admin's password. Prefer VIGIL_INIT_ADMIN_PASSWORD_FILE.", true],
          [
            'VIGIL_SIGN_UPS',
            'off',
            "The sign-up form: `off` (people come in by invitation, through a sign-in provider or by provisioning) or `approval` (anyone may ask; an admin lets them in). The default of the security policy's Sign-ups, which an admin changes in Settings.",
          ],
          [
            'VIGIL_SECURITY_POLICY',
            'none',
            'Any part of the security policy as JSON, used as its defaults, for example `{"two_step":{"required":"everyone"}}`. One that cannot be read stops Core at start.',
          ],
          ['VIGIL_SECURITY_POLICY_LOCKED', 'false', "The environment's security policy is the policy: Settings shows it read-only."],
          [
            'VIGIL_DISABLE_USER_REGISTRATION',
            'false',
            "No new accounts from the sign-up form or a first sign-in through a provider, whatever else is set (a provider's own first sign-in rule then makes no account). Invitations and provisioning still make accounts.",
          ],
          [
            'VIGIL_PASSWORD_MIN_LENGTH',
            '8',
            'The shortest password Core takes, in characters (8 to 128): sign-up, a password change, one an admin sets, a reset, the secrets password.',
          ],
          [
            'VIGIL_JWT_TTL_S',
            '604800 (7 days)',
            'How long a session lasts at most, in seconds, however much it is used: from a minute to 400 days, the longest a browser keeps a cookie.',
          ],
          [
            'VIGIL_SESSION_IDLE_S',
            '43200 (12 hours)',
            'A session with no request for this long ends, in seconds. 0 turns the idle limit off.',
          ],
          [
            'VIGIL_LOCKED_LOGINS',
            'none',
            'Usernames, comma separated, whose password and username cannot be changed (a shared demo account).',
          ],
          [
            'VIGIL_ALLOWED_ORIGINS',
            'none',
            'Other origins, comma separated, that may use a session cookie and run a passkey ceremony (Vigil reached under a second address).',
          ],
          [
            'VIGIL_TRUSTED_PROXIES',
            'none',
            "Addresses of reverse proxies, comma separated (addresses, ranges such as `172.16.0.0/12`, or `loopback`), whose X-Forwarded-For Core believes. Rate limits then count each client, not the proxy. For Core in a container, a proxy on the host is the gateway of the container's network, not loopback: see [Behind a reverse proxy](/start/installation#behind-a-reverse-proxy). With `VIGIL_TAILSCALE_SERVE` set to a port, loopback is trusted as well.",
          ],
        ],
      },
      {
        title: 'Directory sign-in',
        vars: [
          [
            'VIGIL_LDAP_CHECK_INTERVAL_S',
            '300',
            'How often Core asks the directory about everyone who signs in with it (Settings › Sign-in › Directory sign-in holds the rest). Someone removed or disabled there is signed out within this time. At least 5.',
          ],
        ],
      },
      {
        title: 'Secrets and keys',
        vars: [
          ['VIGIL_SECRET_<NAME>', 'none', "A secret of Core's own, used in configs as `${{ secrets.NAME }}` and never shown.", true],
          [
            'VIGIL_VAULT_KEY',
            'keys/vault.key in the data dir',
            'The 32-byte key (base64 or hex) every secret in the database is sealed with. Without it Core makes and keeps one in keys/vault.key.',
            true,
          ],
          ['VIGIL_WEBHOOK_SECRET', 'none', 'The shared secret webhooks are signed with when a resource has none of its own.', true],
          [
            'VIGIL_GIT_PROVIDERS',
            'none',
            'Git accounts from the environment, never stored: JSON, `[{"domain": "github.com", "accounts": [{"username": "bot", "token": "…"}]}]`.',
            true,
          ],
          [
            'VIGIL_IMAGE_REGISTRIES',
            'none',
            'Registry accounts from the environment, in the same shape (domain docker.io by default).',
            true,
          ],
        ],
      },
      {
        title: 'Monitoring and retention',
        vars: [
          ['VIGIL_MONITORING_INTERVAL_S', '5', "How often Core reads each server's stats and containers, in seconds."],
          [
            'VIGIL_PING_SECONDS',
            '15',
            'How often Core pings each connected agent, in seconds (1 to 300). An agent that brought nothing back for twice as long is closed and shown as unreachable.',
          ],
          [
            'VIGIL_RESOURCE_POLL_INTERVAL_S',
            '300',
            "How often Core checks registries for newer images, the repositories of blueprints from git for changes, and the repositories of apps and builds that [check for new commits](/deploying/webhooks#check-for-new-commits) (unless they set their own interval), in seconds. An app's update windows should be at least this long.",
          ],
          ['VIGIL_KEEP_STATS_FOR_DAYS', '14', 'How long server stats are kept.'],
          ['VIGIL_KEEP_ALERTS_FOR_DAYS', '30', 'How long resolved alerts are kept.'],
          [
            'VIGIL_PUSH_CONTACT',
            'the public address when it is https, else mailto:admin@localhost',
            "Who a browser's push service may write to about this Core (Web Push's VAPID contact): an email address or an https: address. Push services that check it want a real one. See [Installing Vigil as an app](/start/app#notifications).",
          ],
          ['VIGIL_KEEP_RUNS_FOR_DAYS', '0 (for ever)', 'How long Activity (the record of every run and change) are kept.'],
          [
            'VIGIL_KEEP_AUDIT_FOR_DAYS',
            '365',
            'How long audit log events are kept, unless an admin set another number in the app. 0 keeps them for ever.',
          ],
          [
            'VIGIL_AUDIT_FORWARD_ALERT_S',
            '900 (15 minutes)',
            'How far behind an audit log sink may fall, in seconds, before the alert AuditForwardingFailing.',
          ],
          [
            'VIGIL_METRICS_TOKEN',
            'none (off)',
            'Turns on GET /metrics for a bearer of this token (at least 24 characters: `openssl rand -hex 32`).',
            true,
          ],
          [
            'VIGIL_LOG_LEVEL',
            'info',
            "The least a line of Core's log must be to be written: `debug`, `info`, `warn` or `error`. With `debug`, an error's line also holds its stack, and an API call refused for a wrong parameter is logged with the call and the field. Every line carries its time and level, as the agent's do: `time=2026-12-01T10:28:36.998+01:00 level=INFO msg=\"…\"`.",
          ],
        ],
      },
      {
        title: 'AI clients (MCP)',
        vars: [
          [
            'VIGIL_MCP',
            'true',
            'The MCP server at /mcp for AI clients. `false` turns it off whatever Settings › AI says; /mcp then answers 404 and open sessions close.',
          ],
          ['VIGIL_MCP_IDLE_S', '1800', 'How long an MCP session may sit idle before Core closes it, in seconds.'],
        ],
      },
      {
        title: 'Network and safety',
        vars: [
          [
            'VIGIL_FRAME_ANCESTORS',
            'none (no frames)',
            'Origins that may show Vigil in a frame, space or comma separated (https://dash.example.com). A wildcard needs three labels after it.',
          ],
          [
            'VIGIL_REGISTRY_ALLOW',
            'none',
            'Registries on your network (host[:port], as images name them) Core may read newer tags from, over plain http when they do not speak https.',
          ],
          [
            'VIGIL_KEV_FILE',
            '<data dir>/kev.json',
            "A copy of CISA's list of known exploited vulnerabilities, to mark findings in scans. Nothing is fetched: put the file there yourself.",
          ],
          [
            'VIGIL_SCAN_HOLD_S',
            '86400 (a day)',
            'How long an auto update a vulnerability policy held up waits before it is tried again for the same images.',
          ],
          [
            'VIGIL_TEMPLATE_SOURCE_ALLOW',
            'none',
            'host:port pairs on your network a template source may be read from, plain http included.',
          ],
          ['VIGIL_GITHUB_URL', 'https://github.com', "GitHub's address, for GitHub Enterprise Server."],
          [
            'VIGIL_GITHUB_API_URL',
            'https://api.github.com, or <VIGIL_GITHUB_URL>/api/v3',
            "GitHub's API address, for GitHub Enterprise Server.",
          ],
        ],
      },
      {
        title: 'Switches',
        vars: [
          ['VIGIL_EVERYONE_VIEWS', 'false', 'Everyone signed in may read everything.'],
          ['VIGIL_READ_ONLY_UI', 'false', 'Non-admins cannot change anything from the web app (API keys still can).'],
          ['VIGIL_NO_CONFIRM_DIALOGS', 'false', 'Destructive buttons run without asking first.'],
          ['VIGIL_ADMINS_CREATE_ONLY', 'false', 'Only admins create resources.'],
        ],
      },
      {
        title: 'Upgrades',
        vars: [
          [
            'VIGIL_UPDATE_REGISTRY',
            'ghcr.io/mako-code',
            "Where Vigil's release images are published: Core reads the newest versions of vigil-core and vigil-agent there, and nowhere else. A registry on your network (a mirror) may be private and plain http.",
          ],
          ['VIGIL_UPDATE_CORE_IMAGE', '<VIGIL_UPDATE_REGISTRY>/vigil-core', 'The Core image Core upgrades to, when it is named otherwise.'],
          [
            'VIGIL_UPDATE_AGENT_IMAGE',
            '<VIGIL_UPDATE_REGISTRY>/vigil-agent',
            'The agent image agents upgrade to, when it is named otherwise.',
          ],
          [
            'VIGIL_UPDATE_PULL_REGISTRY',
            'VIGIL_UPDATE_REGISTRY',
            'The name the servers pull the release images by, when they reach the registry under another name than Core does.',
          ],
          [
            'VIGIL_UPDATE_KEY',
            'the cosign.pub Core ships with',
            'The public key (a file, or the PEM itself) release images must be signed with. Leave it unset unless you sign images of your own.',
          ],
          ['VIGIL_UPDATE_CHECK', 'true', 'Read the release channel once a day by itself. Off, only Check now (Settings › Core) reads it.'],
          [
            'VIGIL_UPGRADE_TIMEOUT_S',
            '120',
            "How long, in seconds (10 to 900), an upgraded agent has to connect again before its upgrade is rolled back. Core's own gets at least 180.",
          ],
        ],
      },
      {
        title: 'Backups to S3',
        vars: [
          ['VIGIL_BACKUP_S3_BUCKET', 'none (off)', 'The bucket every database backup is also uploaded to.'],
          ['VIGIL_BACKUP_S3_ENDPOINT', 'AWS', 'An S3-compatible endpoint (MinIO, R2, B2).'],
          ['VIGIL_BACKUP_S3_REGION', 'us-east-1', "The bucket's region."],
          ['VIGIL_BACKUP_S3_PREFIX', 'vigil/', 'A prefix for the objects.'],
          ['VIGIL_BACKUP_S3_ACCESS_KEY_ID', 'none', 'The access key.', true],
          ['VIGIL_BACKUP_S3_SECRET_ACCESS_KEY', 'none', 'Its secret.', true],
          ['VIGIL_BACKUP_S3_ALLOW_HTTP', 'false', 'Let the endpoint be plain http (a MinIO on the same host).'],
        ],
      },
      {
        title: 'AWS build machines',
        vars: [
          [
            'VIGIL_AWS_ACCESS_KEY_ID',
            'none',
            'The key Core starts and terminates the EC2 instances of AWS build machines with. Only this name is read: `AWS_ACCESS_KEY_ID` is not.',
          ],
          ['VIGIL_AWS_SECRET_ACCESS_KEY', 'none', 'Its secret.'],
          ['VIGIL_AWS_SESSION_TOKEN', 'none', 'A session token, for temporary credentials.'],
          ['VIGIL_AWS_EC2_ENDPOINT', 'AWS', 'Another EC2 endpoint.'],
        ],
      },
    ],
  },
  {
    id: 'agent',
    title: 'The agent',
    intro:
      "The agent (`vigil-agent`, the image or the one file) reads these at start. Core's own agent is the same program, started by Core: it gets the agent settings below that Core was given (`VIGIL_DOCKER`, `VIGIL_PULL_POLICY`, `VIGIL_ALLOWED_PATHS`…), keeps its files in `<data dir>/agent`, and has no secrets of its own.",
    sections: [
      {
        title: 'Connection',
        vars: [
          [
            'VIGIL_CORE_ADDRESS',
            'none',
            'Outbound mode: the agent dials Core here (wss://vigil.example.com). A host behind NAT needs no open port. With no Core key given, only a wss:// address or this host is dialled.',
          ],
          ['VIGIL_CONNECT_AS', 'none', 'Outbound mode: the server name to connect as.'],
          ['VIGIL_ONBOARDING_KEY', 'none', 'Outbound mode: the onboarding key that lets a new agent add its own server.', true],
          [
            'VIGIL_CORE_PUBLIC_KEYS',
            'none',
            "Core's public keys this agent trusts, comma separated (Settings › Core shows Core's). An agent with none listens on loopback only and dials only wss:// or this host. A key Core retired is refused even while it is named here.",
          ],
          [
            'VIGIL_TRUST_FIRST_CORE',
            'false',
            'With no Core key given: listen beyond loopback, or dial a plain ws:// address, anyway, and trust and pin the first Core met.',
          ],
          [
            'VIGIL_PING_SECONDS',
            '15',
            'How often the agent pings Core, in seconds (1 to 300). A connection that brought nothing back for twice as long is closed and, in outbound mode, dialled again.',
          ],
          ['VIGIL_PORT', '8461', 'Inbound mode: the port the agent listens on for Core; 0 turns listening off (outbound only).'],
          ['VIGIL_BIND', '0.0.0.0', 'The address the agent listens on.'],
          [
            'VIGIL_LOG_FORMAT',
            'text',
            'How the agent writes its log, and Core too when set for Core: `text` (lines of `time=… level=… msg=…`) or `json` (one object per line, for a log collector). Core passes it to its own agent.',
          ],
        ],
      },
      {
        title: 'Files and paths',
        vars: [
          [
            'VIGIL_ROOT_DIR',
            '/etc/vigil as root, else ~/.vigil',
            "Where the agent keeps apps' folders, git checkouts (of builds, workflow checkouts and the git cache) and its keys.",
          ],
          ['VIGIL_KEYS_DIR', '<root>/keys', 'Where the agent keeps its key pair.'],
          [
            'VIGIL_ALLOWED_PATHS',
            'none (any)',
            'Absolute paths, comma separated, an app may use as its run directory or files on host. Empty allows any.',
          ],
          ['VIGIL_PROC_DIR', '/proc', "Where host stats are read (mount the host's /proc at /host/proc in a container)."],
          ['VIGIL_IGNORE_MOUNTS', 'none', 'Mount points to leave out of disk stats, comma separated.'],
          ['VIGIL_VOLUME_BACKUP_DIR', '<root>/volume-backups', 'Where volume backups to "a folder on this server" go.'],
          [
            'VIGIL_SELF_CONTAINER',
            'found by itself',
            'The name or id of the container the agent (or Core) runs in, when it cannot tell by itself. The servers page marks that container as Vigil and never offers to adopt it.',
          ],
        ],
      },
      {
        title: 'Terminals',
        vars: [
          ['VIGIL_DISABLE_TERMINALS', 'false', 'No server shells on this host.'],
          ['VIGIL_DISABLE_CONTAINER_TERMINALS', 'false', 'No container shells on this host.'],
          ['VIGIL_DEFAULT_TERMINAL_COMMAND', 'bash (zsh on macOS)', 'The shell a server terminal starts.'],
        ],
      },
      {
        title: 'Secrets',
        vars: [
          [
            'VIGIL_SECRET_<NAME>',
            'none',
            "A secret only this host's resources use, as `${{ secrets.NAME }}`, filled in on the host. Core and the browser only ever see «secret».",
            true,
          ],
        ],
      },
      {
        title: 'Tools',
        vars: [
          ['VIGIL_STATS_INTERVAL_MS', '5000', 'How often the agent samples host stats, in milliseconds.'],
          ['VIGIL_SCANNER_IMAGE', 'aquasec/trivy:0.77.0 (pinned by digest)', 'The vulnerability scanner image.'],
          ['VIGIL_SCANNER_CACHE_VOLUME', 'vigil-trivy-cache', 'The volume the scanner keeps its vulnerability database in.'],
          ['VIGIL_HELPER_IMAGE', 'busybox:1.37 (pinned by digest)', 'The small image volume backups, restores and file edits run in.'],
          [
            'VIGIL_DOCKER',
            'on',
            "Whether the agent drives this host's Docker. `off`: it never opens the Docker socket or runs the docker CLI, and has sandboxes, a host terminal, processes and usage only (for a Mac whose Docker another server already manages). Its server says **Docker off**, has no Containers, Compose, Images, Networks or Volumes tabs, and takes no app. See [An agent without Docker](/fleet/connecting#without-docker).",
          ],
          [
            'VIGIL_PULL_POLICY',
            'always',
            "When a deploy pulls its images: `always` (every deploy) or `missing` (only an image this server does not have; for rate-limited or air-gapped hosts). Pull images, auto updates and a CI's call pull whatever it says. Core's own agent reads it from Core's environment. See [Pull policy](/deploying/apps#pull-policy).",
          ],
          ['VIGIL_MSB_BIN', 'msb on PATH, then ~/.microsandbox/bin/msb', 'The microsandbox CLI, for sandboxes.'],
        ],
      },
    ],
  },
  {
    id: 'cli',
    title: 'The CLI',
    intro: 'The `vigil` command reads these before its profile. Flags win over both.',
    sections: [
      {
        title: 'Connection',
        vars: [
          ['VIGIL_PROFILE', 'the default profile', 'Which profile in ~/.config/vigil/config.json to use.'],
          ['VIGIL_URL', "the profile's", "Core's address."],
          ['VIGIL_API_KEY', "the profile's", 'An API key.'],
          [
            'VIGIL_API_SECRET',
            "the profile's",
            'Its secret. Prefer this to --secret: other people on the machine can read a command line.',
          ],
          [
            'VIGIL_IMPORT_KEY',
            'asked for',
            "For `vigil import`: the API key of the tool you import from (Komodo: or `--source-key`; Portainer's token and Arcane's key are never an argument, and asked for when not set).",
          ],
          [
            'VIGIL_IMPORT_TOKENS',
            'asked for',
            'For `vigil import portainer|arcane`: the passwords of the git and registry accounts the tool never returns, as JSON by row id (`{"GitAccount:github.com|bot": "…"}`); asked for without echo when not set.',
          ],
          [
            'VIGIL_IMPORT_SECRET',
            'asked for',
            "For `vigil import`: that key's secret, never an argument ([Import from another tool](/operations/import)).",
          ],
          ['VIGIL_SECRETS_PASSWORD', 'asked for', 'The secrets password, for `vigil export` and `vigil unlock-secrets`.'],
          [
            'VIGIL_OIDC',
            'off',
            "`1`: sign in with the CI job's own identity instead of a key, as `--oidc` does (GitHub Actions, GitLab CI). Needs `VIGIL_URL` and a CI trust rule.",
          ],
          ['VIGIL_OIDC_RULE', 'the one rule that matches', 'The CI trust rule to sign in under, when more than one matches the job.'],
          ['VIGIL_OIDC_AUDIENCE', '`VIGIL_URL`', "The audience the job's token is asked for. It must be Vigil's public URL."],
          [
            'VIGIL_INSECURE',
            'off',
            "`1`: with `VIGIL_OIDC`, send the job's token to a plain `http://` Vigil that is not on this machine, as `--insecure` does. Only on a network that is yours.",
          ],
          ['VIGIL_ID_TOKEN', 'none', "GitLab CI: the job's ID token, declared under `id_tokens:` with `aud` set to Vigil's public URL."],
        ],
      },
    ],
  },
];

/** Names Vigil sets for itself, or that only its tests read: never documented as settings. */
export const INTERNAL = [
  'VIGIL_TERMINAL', // a container shell's own mark
  'VIGIL_SOCKET',
  'VIGIL_EXIT_WITH_STDIN', // what Core gives the agent it runs for its own host
  'VIGIL_VERSION',
  'VIGIL_UPGRADE_PLAN', // the image's own version, and the plan an upgrade gives its helper container
  'VIGIL_CARE_ONLY',
  'VIGIL_REACH_PROBE_URL',
  'VIGIL_REGISTRY_CACHE_S',
  'VIGIL_IMAGE_SCAN_EVERY_S',
  'VIGIL_SECRETS_GRANT_S',
  'VIGIL_MSB_HYPERVISOR',
  'VIGIL_APPROVAL_HOUR_MS',
  'VIGIL_BREAK_GLASS_MINUTE_MS',
  'VIGIL_CI_JWKS_REFETCH_S',
  'VIGIL_CI_JWKS_KEEP_S',
  'VIGIL_CI_CREDENTIAL_S', // tests
  'VIGIL_SECRET_',
  'VIGIL_SECRET_NAME',
  'VIGIL_SECRET_NAME_FILE',
  'VIGIL_SECRET_DB_FILE',
  'VIGIL_X',
  'VIGIL_X_FILE',
  'VIGIL_START_',
  'VIGIL_END_', // examples in comments
  'VIGIL_METRICS_TOKEN_FILE',
  'VIGIL_VAULT_KEY_FILE',
  'VIGIL_IMAGE_REGISTRIES_FILE', // the _FILE forms
];

---
title: Access to secrets
---

# Access to secrets

Access is given by **environment and path**, with the same levels as everywhere in Vigil and one extra permission.

| Level | Lets you |
|---|---|
| None | Nothing. The names are not listed either |
| View | See names, descriptions, where a secret is used and its history. See plain values. A secret's value stays hidden |
| Use (Operate) | Name it in a resource you save and have it filled in when that resource deploys |
| Manage | Set, remove, roll back, move and delete |
| **Reveal** | Read a secret's value as typed, one at a time |

Reveal is separate. Manage does not include it, and neither does being able to use a secret.

Admins hold Manage and Reveal everywhere.

## Grants

A grant gives a person, a group or everyone a level on a pattern: an environment, a colon, a path.

| Pattern | Covers |
|---|---|
| `production:/shop/**` | Everything under `/shop` in Production |
| `staging:/shop/payments/*` | The secrets directly in `/shop/payments` in Staging |
| `base:/**` | Every base value |
| `*:/**` | Everything in every environment that is **not protected** |

`*` matches any run of characters in one folder or name. `**` matches any number of folders. `*` as the environment never covers a protected environment: a protected one must be named.

```sh
vigil write SetSecretGrant '{"subject": {"type": "UserGroup", "id": "payments"},
  "pattern": "production:/shop/payments/**", "level": "Manage", "reveal": true}'
vigil read ListSecretGrants
```

Grants add up over a person, their groups and everyone. `SetSecretGrant` with level `None` and no Reveal removes one.

To check one person or group, open **Resources** on their settings page. **Secret paths** shows their direct grants.
Select a path to edit it in the environment's **Access** tab. A pattern starting with `*:` opens the base environment,
where you can edit the shared grant for all unprotected environments.

`ListPermissions` lists your own direct grants. Admins can use `ListGrantsOf` for a user or group. A row with
`resource_target.type` set to `Secrets` carries the path pattern in `resource_target.id`. Its `specific` array
contains `Reveal` when granted. Use `ListSecretGrants` for the full list, including grants to everyone.

In the app, an admin opens an environment and its **Access** tab. It lists the grants that count there, each with **Who**, **Where** (the pattern), **Level** and **Reveal**. A grant for every unprotected environment (`*`) counts there too. A level or **Reveal** changed in the row applies at once, and the bin removes the grant. **Add a grant** asks for who (Everyone, a group or a person), the **Folders** in that environment (`/**`, `/shop/**`, `/shop/*`), the **Level** (View, Use or Manage) and **Reveal**. Everyone can never be given Reveal.

### The grant every install starts with

Everyone signed in may **use** secrets in unprotected environments (`*:/**` at Use), so whoever may save an app can name them in it. It also means everyone sees names. Nobody gets anything in a protected environment this way.

To give Use only by grant:

```sh
vigil write SetSecretsPolicy '{"default_use": "nobody"}'
```

## Use is checked twice

**When you save** a resource, Vigil checks every secret its config names, in the resource's environment, including secrets those refer to. If you may not use one, the save is refused and names it:

```txt
You may not use /shop/payments/STRIPE_KEY here. Ask an admin for Use on it (Secrets › Access),
or take it out of the config.
```

**When it runs**, Vigil checks again, against whoever saved the resource last. Grants change, so a deploy next month is checked next month. If that person has lost Use, the deploy stops before anything is sent:

```txt
Secrets: ana may not use /shop/payments/STRIPE_KEY, so nothing was deployed. Someone who may use
it saves this again, or an admin gives Use on it (Secrets › Access).
```

It does not matter who presses Deploy. A resource an admin saved last passes.

[Core's own secrets](/security/secrets#secrets-that-never-enter-the-database) (`VIGIL_SECRET_<NAME>` in Core's environment) live in no environment. Use is asked for them as for a base value at the root: `${{ secrets.REGISTRY_TOKEN }}` needs Use on `base:/REGISTRY_TOKEN`, whatever environment the resource reads.

## Reading a value

The **Secrets** badge counts names you can see, including plain variables. A name with values in several environments
counts once. `CountStoredSecrets` returns the same total without sending any names or values.

No list carries a secret's value, for anyone. `ListStoredSecrets`, `GetSecret` and the history calls show names, versions and digests. To read one value:

```sh
vigil secrets get STRIPE_KEY --env production --path /shop/payments
```

`RevealSecret` needs Reveal on that secret. Once a [secrets password](/security/secrets#the-secrets-password) is set, it also needs a session that proved the password in the last five minutes, for admins and everyone else. Someone who holds Reveal on anything may unlock.

A value for one server or swarm also needs View on that server or swarm, in every call that reads, exports, compares or lists it. Without it, the answer is that there is no such server.

Every read is recorded in the [audit log](/security/audit-log) as `secret.revealed`: who, which secret, which environment and version, from which address, with which API key. It also leaves a run. The value is never part of either.

Comparing two versions with their values, making a secret plain, exporting with values and making a share link are reads too. They are checked and recorded the same way.

## API keys

A key reads a value only inside its **reveal paths**. The one exception is an admin's key with Manage access on all resources and no reveal paths: it is that admin, and once a secrets password is set needs it the same way. Any other key without reveal paths reads no value, whatever its person may reveal, and the secrets password does not change that. It is told so:

```text
RevealSecret: This API key has no reveal paths, so it reads no secret's value (/shop/payments/STRIPE_KEY in Production); the secrets password does not change that. Use a key whose reveal paths cover it
```

A key with reveal paths asked for a secret outside them is told that it is outside them. For a CI job, give a key reveal paths:

```sh
vigil write CreateApiKey '{"name": "ci deploy", "access": "View",
  "reveal_paths": ["staging:/shop/**"]}'
```

- You can give a key only the patterns of your own grants that carry Reveal, word for word (an admin, any pattern), at most 20. You do it signed in yourself, not with a key, and with your session unlocked once a secrets password is set.
- Inside its paths the key reads without the secrets password. Outside them it reads nothing.
- If you lose Reveal, the key does too.
- Each read is recorded with the key's name.

A View only key with reveal paths may call `RevealSecret` and `ExportSecrets` and still nothing else that writes.

### A key for chosen resources {#key-for-chosen-resources}

A key that reaches only chosen resources or tags has no access to secrets outside its reveal paths, whatever its access and its person's. A secret feeds every app that names it, also the ones the key does not reach. So such a key, a Manage key included:

- sets, imports, moves, rolls back and deletes no secret;
- reads and uses (names in an app it saves) only secrets inside its reveal paths;
- is told of no other secret, in no list, history or approval request.

To let such a key save an app that names secrets, give it reveal paths that cover them:

```sh
vigil write CreateApiKey '{"name": "shop editor", "access": "Manage",
  "resources": [{"type": "App", "id": "shop"}, {"type": "Server", "id": "edge-1"}],
  "reveal_paths": ["production:/shop/**"]}'
```

An app such a key saved last runs as that key. If the app names a secret outside the key's paths, its next deploy stops and names the key: save the app again in Vigil. Deploying an app someone else saved needs none of this.

## AI clients

Over [MCP](/ai/mcp), an AI client can read secret names, where they are used and their history. It can never read a value or set one it chose, whatever its key carries. With Manage, it can still roll a secret back, revert a change, restore an environment, or have Vigil generate or rotate a value: none of these passes a value through the client.

## What a grant is worth

Manage on a secret is the right to choose its value, and a value is data wherever Vigil puts it. It is never part of a command:

- **In a command** (an app's commands before and after a deploy and its command wrapper, a build's command before the build, a checkout's commands, a sandbox's command) a secret is an environment variable of that one process. Whatever the value holds, quotes, `$( )`, a `;` or line breaks, the command reads it and nothing of it runs. See [Use a secret in a command](./using-secrets#use-a-secret-in-a-command).
- **In a workflow's script** it is text inside a string, never code.
- **In a compose file, an env file, a build's arguments or a Dockerfile written in Vigil** it never adds a line ([a value with a line break](./using-secrets#a-value-with-a-line-break)).
- **In extra arguments** of `docker compose` and `docker build` it is one argument, never an option of its own ([In extra arguments](./using-secrets#in-extra-arguments)).

Two places are left where a value is more than its own text, both inside one line:

- **One line of a compose file.** A value can end the quotes it stands in and add to that line: in `command: ["run", "${{ secrets.ARG }}"]` it can add a second argument. It cannot leave the key it is under. Write the value on a line of its own (`- ${{ secrets.ARG }}`), or give Manage on that secret to people you would let change that line.
- **One instruction of a Dockerfile written in Vigil.** In `RUN curl -H "Authorization: ${{ secrets.TOKEN }}" …` the value is text in a command the build runs. Do not write a secret into a Dockerfile at all (it stays in the image's history): hand it over under a build's [**Secret args**](/deploying/builds) (`secret_args`) and read it in the `RUN` from `/run/secrets/`.

Whoever sets a value also decides what the things that use it are given: a wrong database address is still a wrong database address. That is what a secret is for.

## What access does not stop

- Someone with Manage on an app and Attach on its server can read the secrets that app uses, by running a container that prints its environment.
- An admin can make Core use any secret anywhere. The secrets password guards reading, not using.

## Related

- [Permissions](/security/permissions)
- [API: secret access](/reference/api/security#secret-usage-access-and-sharing)

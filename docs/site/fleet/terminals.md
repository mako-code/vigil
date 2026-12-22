---
title: Terminals
---

# Terminals

A terminal is a shell on a server, or inside a container, an app's service or a sandbox, from your browser or from `vigil ssh`. Terminals are kept on the server by its agent: close the tab, open it again later, and the session is still there, with what it printed replayed.

## Opening one

- **On a server**: its page's **Terminal**, or **Terminals** (under Fleet) → **A shell on** the server, or **New terminal**. It runs the agent's default shell (`bash`, `zsh` on a Mac; `VIGIL_DEFAULT_TERMINAL_COMMAND` changes it), or the shell you pick.
- **In a container**: the **Shell** tab on its page, or the shell button on its row in **Containers**. Vigil runs an exec of the best shell the image has (**Auto**), or the one you pick (`bash`, `ash`, `sh`); **Attach** connects to its main process instead. **Full page** opens the same shell on a page of its own.
- **In an app's service**: the **Shell** tab on its page, or the shell button on its row in the app's services.
- **In a sandbox**: **Shell** on its page (`msb exec -t` in the microVM).

A shell in a tab is fresh: it ends when you leave. **New terminal** on **Terminals** makes a kept one instead: a server shell, a shell in a container, or attached to a container's main process (with **Attach**), with a name of your choosing.

Each terminal has a name, so you can keep several on one target ("migrations", "logs"). **Terminals** lists every one you can reach, alive or not, with what it is attached to, when it was opened and how much it has kept; a search finds one when there are several. Under the list, **A shell in a container** offers a fresh shell in each running container.

A terminal's page is one line over the terminal: its name and what it is attached to, how the connection stands, the shell (choosing another makes the session again with it), **Copy what you select**, find (**⌘F**), **Reconnect** and **Close session**. The terminal takes the rest of the window. A session whose shell has ended (you typed `exit`, or its server's agent started again) or that was closed offers **Open it again**: a new shell under the same name.

## From your terminal

```sh
vigil ssh web-1                         # a shell on the server
vigil ssh web-1 "df -h"                 # one command, its output, its exit status
echo uptime | vigil ssh web-1 --no-tty  # from a pipe or a script
vigil exec web-1 web-app-1 bash         # a shell in a container
vigil attach web-1 web-app-1            # its main process; Ctrl-P Ctrl-Q detaches
```

`vigil ssh` with a command and no terminal (a pipe, a script, `--no-tty`) runs it whole and exits with its status, as `ssh` does. See [the CLI](/reference/cli#vigil-ssh).

From the API, `POST /terminal/run` runs one command on a server with no terminal and streams its output as lines of JSON, then its exit status:

```sh
curl -N -X POST https://vigil.example.com/terminal/run \
  -H "X-Api-Key: $VIGIL_API_KEY" -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"target": {"type": "Server", "params": {"server": "web-1"}}, "command": "df -h", "tty": false}'
```

`/terminal/run/container`, `/terminal/run/app` and `/terminal/run/sandbox` do the same inside one. With `terminal` (and `init` to make it when it is not there), the command runs in a named terminal instead.

Every command run this way is recorded in Activity, as the API's `ExecuteTerminal` records it: who ran one, on which server, in which terminal and with what exit status. The command itself is not kept.

## Who may open one

A terminal needs the **Terminal** permission on its target. An app or sandbox has the specific permissions you have on its own, plus those you have on the server (or swarm) it runs on, so **Terminal** on a server opens shells in everything there. Attaching to a container's main process needs **Attach**. No level implies either: Manage on a server does not open a shell on it.

An agent can refuse terminals altogether: `VIGIL_DISABLE_TERMINALS` for host shells, `VIGIL_DISABLE_CONTAINER_TERMINALS` for container shells. Its server's page then says terminals are off there.

::: warning A host shell is root on the host
The agent runs as root (it drives Docker), and so does a shell it opens. Grant **Terminal** on a server as you would grant root on it.
:::

## Cleaning up

**Close session** on a terminal's page, or **Close** on its row, ends its shell and its history goes (`DeleteTerminal`); both ask first. **Close all** on **Terminals** ends every session you may reach, on every server (`DeleteAllTerminals` with no params). The same call takes `server` for one server, or `servers` for several:

```http
POST /api/v1/DeleteAllTerminals
{ "servers": ["web-1", "web-2"] }
```

## Related

- [Permissions](/security/permissions)
- [API: terminals](/reference/api/fleet#terminals)

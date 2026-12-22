---
title: Directory sign-in (LDAP)
---

# Directory sign-in (LDAP)

People can sign in to Vigil with their account in your directory: OpenLDAP, Active Directory, 389 Directory Server or any other LDAP v3 server. They use the usual sign-in page, with the username (or email) and password they use everywhere else. Their directory groups can set their Vigil groups at each sign-in.

You set it up in **Settings › Sign-in › Directory sign-in** (admins only): **Sign-in** shows the directory as a row, on or off, that opens its page.

## How a sign-in works

When directory sign-in is on and someone signs in with a name that is not a Vigil account of its own:

1. Vigil connects to the first server that answers, over TLS (see [Connections](#connections)).
2. It binds with its own directory account (the **bind DN**) and searches for the person under the **search base** with the **filter**. What they typed goes into `{username}`, escaped (RFC 4515), so `*)(uid=*` is looked for as those eight characters, never as a wildcard.
3. It binds as the person's DN, on a connection of its own, with the password they typed. An empty password is refused before anything is sent: an empty bind is an anonymous one, which most servers accept.
4. It reads their groups, checks they may sign in, and makes their Vigil account the first time (or brings it up to date): their display name and email follow the directory (an email removed there goes here too).
5. Two-step sign-in follows, when they turned it on, and only then do their mapped groups change.

A wrong password, an unknown username and a username that matches more than one person give the same answer, "That username and password do not match", and take the same time: when nobody is found, Vigil still makes a second connection and a bind that cannot succeed, so the directory is asked the same things either way. A bind the directory refuses for another reason (an account a 389 server has inactivated, say) answers the same too; Core's log has the directory's own words. Wrong tries count as they do for a Vigil password: by default, five within 15 minutes make the name wait (see [Lockout](./policies#lockout)).

At most 32 directory sign-ins wait on the directory at once. Past that, the next is told "The directory cannot be reached … Try again in a moment" instead of opening more connections.

A directory user's password is the directory's. Vigil keeps none: **Set a password** is not offered for them, and **Your account › Sign-in** says to change it in the directory.

Where Vigil asks a person to confirm it is them (turning two-step sign-in on or off, new recovery codes, adding or removing a passkey), a directory user types their directory password, and Vigil checks it with a bind as their DN. A code from their authenticator works too, once two-step sign-in is on. While the directory cannot be reached, or directory sign-in is off, those changes wait.

### Vigil accounts always sign in locally

A name that is a Vigil account of its own (made on **Users**, or the first admin) always signs in with its Vigil password, and the directory is never asked. So an admin can always sign in, even when the directory is down or its settings are wrong. Keep at least one such admin account.

This also means a directory user whose username is already a Vigil account cannot sign in until an admin renames one of the two: the Test button says so.

## Set it up

### OpenLDAP

| Field | Example |
|---|---|
| Servers | `ldaps://ldap.example.org:636` |
| Bind DN | `cn=vigil,ou=services,dc=example,dc=org` |
| Bind password | the service account's password |
| People › Search base | `ou=people,dc=example,dc=org` |
| People › Filter | `(&(objectClass=person)(\|(uid={username})(sAMAccountName={username})(mail={username})))` (the default) |
| Username from | `uid, sAMAccountName` (the default) |
| Groups › Read groups from | **A group search** (OpenLDAP has no `memberOf` unless its memberof overlay is loaded) |
| Groups › Search base | `ou=groups,dc=example,dc=org` |
| Groups › Filter | `(\|(member={dn})(uniqueMember={dn})(memberUid={username}))` (the default: groupOfNames, groupOfUniqueNames and posixGroup) |

Give the service account read access to people and groups, and nothing more. For example, in `slapd.conf` terms:

```txt
access to dn.subtree="ou=people,dc=example,dc=org" attrs=userPassword
  by anonymous auth
  by * none
access to dn.subtree="dc=example,dc=org"
  by dn.exact="cn=vigil,ou=services,dc=example,dc=org" read
```

### Active Directory

| Field | Example |
|---|---|
| Servers | `ldaps://dc1.corp.example.com:636`, `ldaps://dc2.corp.example.com:636` |
| Bind DN | `CN=svc-vigil,OU=Service Accounts,DC=corp,DC=example,DC=com` (or `svc-vigil@corp.example.com`) |
| People › Search base | `OU=Staff,DC=corp,DC=example,DC=com` |
| People › Filter | `(&(objectClass=user)(objectCategory=person)(\|(sAMAccountName={username})(userPrincipalName={username})))` |
| Username from | `sAMAccountName` |
| Display name from | `displayName, cn` |
| Groups › Read groups from | **The person's memberOf** |

A disabled AD account (`userAccountControl` with ACCOUNTDISABLE) is refused, and so is an OpenLDAP account locked by ppolicy (`pwdAccountLockedTime`) or a 389 account with `nsAccountLock: TRUE`. AD's `memberOf` lists direct groups only. Turn on **Include nested groups (Active Directory)** under **Groups** to also count the groups a person is in through other groups: Vigil makes one more search, `(member:1.2.840.113556.1.4.1941:={dn})`, under the group search base (or, when none is set, the domain's root taken from the user search base, `DC=corp,DC=example,DC=com` for `OU=Staff,DC=corp,DC=example,DC=com`). For example, with `CN=Platform` holding `CN=Ops` and Alice in `CN=Ops`, a mapping of `CN=Platform,OU=Groups,DC=corp,DC=example,DC=com` takes Alice in. The rule is Active Directory's own; other directories answer it with nothing.

## Connections {#connections}

| Server address | What happens |
|---|---|
| `ldaps://host:636` | TLS from the first byte. The best choice. |
| `ldap://host:389` | StartTLS before anything else; a server that cannot do it is refused. |
| `ldap://host:389` with **Allow plain ldap:// without TLS** | No TLS at all. Vigil's bind password and every person's password cross the network as typed: the page warns you. Use it only for a directory on the same host or a private link you trust. |

TLS checks the server's certificate against the system's certificate authorities and its name against the address. A directory with a certificate from your own CA needs that CA in **CA certificate** (PEM):

```txt
-----BEGIN CERTIFICATE-----
MIIDdzCCAl+gAwIBAgIUQ…
-----END CERTIFICATE-----
```

Write the address with the name the certificate is for (`ldaps://ldap.example.org`, not its IP address, unless the certificate names the IP). Several servers are tried in order while one does not answer.

Vigil looks a server's name up once for each connection, refuses a link-local or cloud metadata address, and connects to the address it checked. A directory on a private or loopback address is fine.

The bind password is sealed with Core's vault key in the database and never sent back to the browser. To see it again, press the eye in the field: when a [secrets password](./secrets#the-secrets-password) is set, Vigil asks for it first. Each reveal is in the log.

To remove it, turn **Sign in with the directory** off and save, then press **Remove the bind password** under the field (the same rule as the eye: the secrets password first, when one is set). With sign-in on it stays, since Vigil binds with it. Over the API: `UpdateLdapSettings {"remove_bind_password": true}`.

The saved bind password only goes where it went before. When you add a server address, turn on **Allow plain ldap:// without TLS**, or change the **CA certificate**, type the bind password again in the same change (and in a **Test** of such a draft), or Vigil answers "Type the bind password again: with a new server address it is not sent without it". So nobody can learn it by pointing Vigil at a server of their own.

## Groups {#groups}

**Directory groups to Vigil groups** maps a directory group to a Vigil user group. A directory group is written as its name (`ops`) or its whole DN (`cn=ops,ou=groups,dc=example,dc=org`); case, spaces after commas and how a character is escaped (`\,` or `\2C`) do not count.

At each sign-in, for each Vigil group that has a mapping, the person is added when they are in one of its directory groups and taken out when they are in none. Vigil groups with no mapping are left as they are, so you can still add people to them by hand. The change is in the log as UpdateUserGroupsFromDirectory.

| Directory group | Vigil group |
|---|---|
| `vigil-admins` | Operators |
| `cn=developers,ou=groups,dc=example,dc=org` | Developers |

Mapping by name matches a group of that name anywhere the directory says the person is a member. Where people (or a delegated admin) can make groups, map by DN, which names one group only.

**Only these may sign in** limits sign-in to members of the groups you list (names or DNs, as in the mappings). Empty, anyone the filter finds may sign in.

## When someone leaves {#leaving}

Every 5 minutes (`VIGIL_LDAP_CHECK_INTERVAL_S`, see [Configuration](/start/configuration#core-directory-sign-in)) Vigil asks the directory about every person who signs in with it. Someone deleted, disabled, locked, no longer matched by the filter, or no longer in a group that may sign in is signed out everywhere: their sessions end and their API keys stop working, so within 5 minutes at most. The check reads the person's own entry, so another username does not sign anyone out: neither one they gave their Vigil account under **Your account** nor a filter that finds people by email. They keep signing in with their directory name. Their Users page says **Refused by the directory**, with the reason.

A directory that cannot be reached changes nothing: nobody is signed out because of an outage. A person the directory will not answer about (it refers Vigil to another server for their entry) is skipped and asked again next time; everyone else is still asked. Commands they started from a terminal page end with their sessions, as their open pages do. When the directory lets them in again, their next sign-in works and clears the mark.

Turning directory sign-in off stops new sign-ins for directory users. Sessions they already have run until they end; to end them at once, [deactivate](./users#deactivating-someone) the users on **Settings › Users**.

Passkeys still work for directory users. A passkey sign-in asks the directory first, as the regular check does.

## Test it {#test}

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/directory-dark.jpg">
  <img src="../public/shots/directory-light.jpg" alt="Directory sign-in in Settings: the form, with Test beside it">
</picture>

**Test**, beside the form, binds with Vigil's account and looks up the username you type, with what is in the form now (saved or not). It never asks for or tries anyone's password. It shows each step, then what Vigil would see:

```txt
✓ Connected to ldaps://ldap.example.org:636 (TLS)
✓ Bound as cn=vigil,ou=services,dc=example,dc=org
✓ Found uid=alice,ou=people,dc=example,dc=org
✓ 2 directory groups under ou=groups,dc=example,dc=org
```

followed by the DN, the Vigil username, the email, the directory groups, which mapped Vigil groups they would be in and out of, and whether they may sign in.

## Troubleshooting {#troubleshooting}

| The test says | What to do |
|---|---|
| `nothing answers there` | The address or port is wrong, or a firewall is in the way. Core connects from its own container. |
| `its certificate is not trusted … give the CA certificate` | Paste your CA's certificate (PEM) into **CA certificate**. |
| `its certificate is for another name` | Write the address with the name in the certificate. |
| `The directory refused Vigil's bind DN and password` | Check the bind DN (AD also takes `user@domain`) and type the password again. |
| `Type the bind password again …` (on Save or Test) | You added an address, allowed plain ldap:// or changed the CA certificate: type the bind password in the same change. |
| `no answer in time` | The server took longer than **Time to answer**, for the connection, the TLS handshake (StartTLS included) or a search. |
| `The directory refused the bind: … confidentiality required` | The server wants TLS: use `ldaps://`, or turn off **Allow plain ldap://**. |
| `The user search base … is not in the directory` | Check the search base's spelling and that Vigil's account may read it. |
| `No entry under … matches …` | The filter does not find the person: the test shows the filter as sent. |
| `More than one directory account matches` | Make the filter stricter, so one username finds one person. On the sign-in page this says only that the username and password do not match. |
| `… is already a Vigil account that does not sign in with the directory` | Rename one of them on **Users**. |

On the sign-in page, "The directory cannot be reached" means no server answered: directory users wait, Vigil accounts sign in as usual. Core's log says which address failed and why.

## Related

- [Users, groups and roles](./users)
- [Sign-in providers](./sso)
- [Two-step sign-in and passkeys](./two-step)
- [Secrets](./secrets)

# Bundled data

`common-passwords.txt.gz`: the 20,000 most used passwords of eight characters or more, one a line, lower case, most
used first. Core refuses a new password that is on it while the security policy's "Refuse common passwords" is on
(`packages/core/src/policy.ts`, `commonPasswords`).

Made from `100k-most-used-passwords-NCSC.txt` of the SecLists collection (MIT licence,
https://github.com/danielmiessler/SecLists), which is the UK NCSC's list of the 100,000 passwords seen most often in
breaches (from Have I Been Pwned's data): entries shorter than 8 or longer than 64 characters, and entries with
characters outside printable ASCII, left out; lower-cased; duplicates removed; the first 20,000 kept. It is data: Core
reads it and runs none of it.

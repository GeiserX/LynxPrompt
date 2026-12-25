# LynxPrompt Helm chart

Installs [LynxPrompt](https://github.com/GeiserX/LynxPrompt) 5 and, unless you bring your own, one PostgreSQL. The guide with all commands is [Kubernetes](https://geiserx.github.io/LynxPrompt/kubernetes/).

**Coming from chart 0.x?** `helm upgrade` stops before it changes anything. Version 5 is a second release next to the old one: see [From chart 0.x](https://geiserx.github.io/LynxPrompt/kubernetes/#from-chart-0x).

## What it needs

| Value | What it is |
|---|---|
| `url` | The address that people open |
| `trustedProxy` | How many reverse proxies stand in front, the ingress included. `0` for none, or `cloudflare` |
| `existingSecret` | A Secret that you made, with `DATA_ENCRYPTION_KEY`, `NEXTAUTH_SECRET`, `DB_PASSWORD` and `DB_OWNER_PASSWORD` |

None of them has a default. Keep a copy of `DATA_ENCRYPTION_KEY` outside the cluster: without it, the data is lost.

- Every key of the Secret is the name of a [setting](https://geiserx.github.io/LynxPrompt/configuration/). Settings that are no secret stand under `settings`. The chart refuses a secret there.
- `task` runs one command as a Job: `fresh` once for a new database, `migrate` after an update, `rewrap` to change the key, or `admin <account id>`. No server runs during the first three.
- `database.bundled: false` uses your own PostgreSQL. Then the Secret has `DATABASE_URL` and `DATABASE_OWNER_URL` in place of the two passwords.
- `database.size` counts at the first install. The default has room for the 10 GB that all accounts may store together.
- A value that the chart does not know stops the command, at the top level and under `database`. All of them are in [values.yaml](https://github.com/GeiserX/LynxPrompt/blob/main/charts/lynxprompt/values.yaml).

**`helm uninstall` leaves two things behind:** the volume claim of the database with all data, and your Secret. `kubectl get pvc --selector app.kubernetes.io/instance=<release>` finds the claim. A new release with the same name opens that data again, and needs the same Secret. For an empty start, delete the claim first.

The server signs in to the database with a login that reads and writes rows and cannot change a table. Only a task gets the login of the owner.

The containers run as users without rights, with a read-only root file system and without capabilities. A NetworkPolicy lets only the server and the Job reach the bundled database.

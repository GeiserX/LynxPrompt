# LynxPrompt Helm chart

Installs [LynxPrompt](https://github.com/GeiserX/LynxPrompt) 5 and, unless you bring your own, one PostgreSQL. The guide with all commands is [Kubernetes](https://geiserx.github.io/LynxPrompt/kubernetes/).

**Coming from chart 0.x?** `helm upgrade` stops before it changes anything. Version 5 is a second release next to the old one: see [From chart 0.x](https://geiserx.github.io/LynxPrompt/kubernetes/#from-chart-0x).

## What it needs

| Value | What it is |
|---|---|
| `url` | The address that people open |
| `trustedProxy` | How many reverse proxies stand in front, the ingress included. `0` for none, or `cloudflare` |
| `existingSecret` | A Secret that you made, with `DATA_ENCRYPTION_KEY`, `NEXTAUTH_SECRET`, and `DB_PASSWORD` or `DATABASE_URL` |

None of them has a default. Keep a copy of `DATA_ENCRYPTION_KEY` outside the cluster: without it, the data is lost.

- Every key of the Secret is the name of a [setting](https://geiserx.github.io/LynxPrompt/configuration/). Settings that are no secret stand under `settings`. The chart refuses a secret there.
- `task` runs one command as a Job: `fresh` once for a new database, `migrate` after an update, `rewrap` to change the key, or `admin <account id>`. While `fresh` or `migrate` runs, there is no server.
- `database.bundled: false` uses your own PostgreSQL, from `DATABASE_URL` in the Secret.
- A value that the chart does not know stops the command. All of them are in [values.yaml](https://github.com/GeiserX/LynxPrompt/blob/main/charts/lynxprompt/values.yaml).

The containers run as users without rights, with a read-only root file system and without capabilities. A NetworkPolicy lets only the server and the Job reach the bundled database.

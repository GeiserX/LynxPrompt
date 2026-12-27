# Kubernetes

The Helm chart installs the server and, unless you bring your own, one PostgreSQL. You need Helm 3.14 or newer and a cluster with a default storage class.

Coming from chart 0.x, which runs LynxPrompt 4.x? Start at [From chart 0.x](<#from-chart-0x>).

## Install

Create the Secret first. Its keys are names of [settings](<https://geiserx.github.io/LynxPrompt/configuration/index.md>):

```
kubectl create namespace lynxprompt &&
kubectl --namespace lynxprompt create secret generic lynxprompt --from-env-file=/dev/stdin <<EOF
DB_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DATA_ENCRYPTION_KEY=$(openssl rand -hex 32)
NEXTAUTH_SECRET=$(openssl rand -hex 32)
EOF
```

Show the key, and **copy it to a safe place now**:

```
kubectl --namespace lynxprompt get secret lynxprompt -o go-template='{{base64decode .data.DATA_ENCRYPTION_KEY}}{{"\n"}}'
```

The contents in the database are sealed with it. If you lose it, nobody can read them again, and no backup helps.

Write `values.yaml`:

```
url: https://prompts.example.com
trustedProxy: 1
existingSecret: lynxprompt
settings:
  SMTP_HOST: smtp.example.com
  SMTP_USER: lynxprompt
  SMTP_FROM: lynxprompt@example.com
ingress:
  enabled: true
  className: nginx
  hosts:
    - host: prompts.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: prompts-example-com
      hosts:
        - prompts.example.com
```

- `trustedProxy` counts the ingress too. [Behind a proxy](<https://geiserx.github.io/LynxPrompt/configuration/index.md#behind-a-proxy>) says why the number matters.
- `prompts-example-com` is the Secret with your certificate. You or cert-manager create it.
- Secrets such as `SMTP_PASSWORD` belong in the Secret, so add yours before you install. The chart refuses them in `settings`. If you change the Secret later, run `kubectl --namespace lynxprompt rollout restart deployment/lynxprompt`.
- For your own PostgreSQL, set `database.bundled: false`. The Secret then has `DATABASE_URL` and `DATABASE_OWNER_URL` in place of the two passwords: see [two logins](<https://geiserx.github.io/LynxPrompt/configuration/index.md#the-database-and-the-disk>).
- `database.size` is used at the first install only. The default has room for everything that accounts can store.
- All values are in [values.yaml](<https://github.com/GeiserX/LynxPrompt/blob/main/charts/lynxprompt/values.yaml>).

Prepare the database, once. Then start the server:

```
helm repo add lynxprompt https://geiserx.github.io/LynxPrompt &&
helm install lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=fresh --wait --wait-for-jobs &&
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

To become the admin, sign in once. Then add `SUPERADMIN_EMAIL: you@example.com` to `settings` in `values.yaml`, and run the `helm upgrade` command again.

With `task`, the chart runs one [command](<https://geiserx.github.io/LynxPrompt/configuration/index.md#commands>) as a Job. While `fresh`, `migrate` or `rewrap` runs, there is no server.

If the very first install fails before it creates the Deployment, `helm upgrade` cannot tell the release from one of 4.x. Then run `helm uninstall lynxprompt --namespace lynxprompt`, and install again. Your Secret and the volume of the database stay. Never uninstall a release of 4.x this way: its uploads would go with it.

If a task fails, its log says why:

```
kubectl --namespace lynxprompt logs --selector app.kubernetes.io/component=task
```

The log of the server:

```
kubectl --namespace lynxprompt logs deployment/lynxprompt
```

`helm uninstall` keeps the volume claim of the database, and your Secret. A new release with the same name opens that data again.

## Update

Make [a backup](<#back-up>) first. This stops the server, runs `migrate` with the new chart, and starts again:

```
kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=0 &&
kubectl --namespace lynxprompt wait --for=delete pod --selector app.kubernetes.io/instance=lynxprompt,app.kubernetes.io/component=web --timeout=120s &&
helm repo update lynxprompt &&
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=migrate --wait --wait-for-jobs &&
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

If `migrate` fails, it changes nothing, and the server stays stopped. Do not go back to an older chart after an update.

The account that runs Helm needs the right to `list` Deployments in the namespace. The chart uses it to check that the release is version 5. A tool that only renders the chart cannot do this check, such as `helm template`, `helm diff` or Argo CD. So preview an upgrade with `helm upgrade --dry-run=server`, and never point a 4.x release in Argo CD to this chart.

Always give Helm your `values.yaml`. With `--reuse-values`, a new chart does not get its new defaults.

## Back up

[Backup and restore](<https://geiserx.github.io/LynxPrompt/backup/index.md>) says what to keep, and why the key belongs in a separate place. This dumps the bundled database:

```
(umask 077; kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump)
```

## Restore

This puts `lynxprompt.dump` into a new release, in a cluster without the namespace `lynxprompt`. You need your `values.yaml` too. Write the `DATA_ENCRYPTION_KEY` that belongs to the dump into a file named `key`, alone on one line. This block creates the Secret with that key and new passwords:

```
KEY=$(grep -xE '[0-9a-fA-F]{64}' key) &&
kubectl create namespace lynxprompt &&
kubectl --namespace lynxprompt create secret generic lynxprompt --from-env-file=/dev/stdin <<EOF &&
DB_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DATA_ENCRYPTION_KEY=$KEY
NEXTAUTH_SECRET=$(openssl rand -hex 32)
EOF
rm key
```

Put your other secrets into it too, such as `SMTP_PASSWORD`. Then start the database without a server, and restore the dump:

```
helm repo add lynxprompt https://geiserx.github.io/LynxPrompt &&
helm install lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set replicaCount=0 --set ingress.enabled=false --wait &&
kubectl --namespace lynxprompt exec -i statefulset/lynxprompt-postgresql -- pg_restore -U lynxprompt -d lynxprompt --single-transaction --exit-on-error --no-acl < lynxprompt.dump
```

`pg_restore` restores everything or nothing. Only if it succeeded, create the login of the server and start it. You can repeat this block:

```
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- psql -U lynxprompt -tAc 'SELECT "readyAt" FROM "Instance"' &&
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=migrate --wait --wait-for-jobs &&
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

If it says that `"Instance"` does not exist, the dump is not in the database yet.

## Change the key

[Change the key](<https://geiserx.github.io/LynxPrompt/backup/index.md#change-the-key>) says when, and what happens to your backups. Make one now, and no other until you are done.

1. Stop the server, and put a new key into the Secret next to the old one:

   ```
   kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=0 &&
   kubectl --namespace lynxprompt wait --for=delete pod --selector app.kubernetes.io/instance=lynxprompt,app.kubernetes.io/component=web --timeout=120s &&
   KEYS=$(kubectl --namespace lynxprompt get secret lynxprompt -o jsonpath='{.data.DATA_ENCRYPTION_KEY_PREVIOUS}:{.data.DATA_ENCRYPTION_KEY}') &&
   echo "$KEYS" | grep -q '^:.' &&
   NEW_KEY=$(openssl rand -hex 32) &&
   BASE64=$(printf %s "$NEW_KEY" | openssl base64 -A) &&
   kubectl --namespace lynxprompt patch secret lynxprompt --type=json --patch-file=/dev/stdin <<EOF
   [{"op": "test", "path": "/data/DATA_ENCRYPTION_KEY", "value": "${KEYS#:}"},
    {"op": "add", "path": "/data/DATA_ENCRYPTION_KEY_PREVIOUS", "value": "${KEYS#:}"},
    {"op": "replace", "path": "/data/DATA_ENCRYPTION_KEY", "value": "$BASE64"}]
   EOF
   ```

   If the block stops without a message, an earlier change is not finished. If it says `The request is invalid`, someone else changed the key at the same time, and the Secret has their key. In both cases continue with step 2. **Copy the new key from the Secret to its safe place first**, with the command in [Install](<#install>).
2. Seal everything again, take the old key out, and start:

   ```
   USED=$(kubectl --namespace lynxprompt get secret lynxprompt -o jsonpath='{.data.DATA_ENCRYPTION_KEY}') &&
   helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=rewrap --wait --wait-for-jobs &&
   kubectl --namespace lynxprompt patch secret lynxprompt --type=json --patch-file=/dev/stdin <<EOF &&
   [{"op": "test", "path": "/data/DATA_ENCRYPTION_KEY", "value": "$USED"},
    {"op": "remove", "path": "/data/DATA_ENCRYPTION_KEY_PREVIOUS"}]
   EOF
   helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
   ```

   If it says `The request is invalid`, the key in the Secret changed while the Job ran. Put the key that you copied in step 1 back as `DATA_ENCRYPTION_KEY`, and run this step again.

## From chart 0.x

Chart 1.0 does not replace a release of chart 0.x. `helm upgrade` stops before it changes anything. You install version 5 as a second release, and import the data with Docker on your own computer.

Read [the upgrade guide](<https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md>) first. It says what changes. Its step 1 prepares a folder with `.env`. Do that, and stay in the folder. The commands here assume that the old release is named `lynxprompt`, in the namespace `lynxprompt`.

### Freeze 4.x and copy it

This replaces step 2 of the guide. Note how many replicas your old deployment has, in case you go back.

```
kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=0 &&
kubectl --namespace lynxprompt wait --for=delete pod --selector app.kubernetes.io/instance=lynxprompt,app.kubernetes.io/component=web --timeout=120s &&
echo "IMPORT_CUTOVER_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> .env &&
rm -rf copy && mkdir copy &&
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt > copy/app.dump &&
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt_users > copy/users.dump
```

Only if you removed a line for the blog or the support forum in step 1, copy that database too:

```
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt_blog > copy/blog.dump
```

```
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt_support > copy/support.dump
```

The uploads are in the volume claim `lynxprompt-uploads`. A small pod reads them:

```
kubectl --namespace lynxprompt apply -f - <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: old-uploads
spec:
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 1001
    runAsGroup: 1001
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: sh
      image: postgres:18.6-alpine3.23
      command: ["sleep", "3600"]
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: [ALL]
      volumeMounts:
        - name: uploads
          mountPath: /uploads
          readOnly: true
  volumes:
    - name: uploads
      persistentVolumeClaim:
        claimName: lynxprompt-uploads
EOF
```

```
kubectl --namespace lynxprompt wait --for=condition=Ready pod/old-uploads --timeout=120s &&
kubectl --namespace lynxprompt exec old-uploads -- tar -C /uploads -cf - . > copy/uploads.tar &&
mkdir -m 755 copy/uploads &&
tar -C copy/uploads -xpf copy/uploads.tar &&
rm copy/uploads.tar &&
kubectl --namespace lynxprompt delete pod old-uploads
```

### Import on your computer

Do step 3 of the guide, and save the exports as in step 5. Then dump the new database:

```
docker compose exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump
```

### Install version 5 next to 4.x

Write `values.yaml` as above, with `existingSecret: lynxprompt5`. The Secret gets the key that the import used. The database starts first, without a server. The block restores the dump into it, and `migrate` creates the login of the server:

```
SECRETS=$(grep -E '^(DB_PASSWORD|DB_OWNER_PASSWORD|DATA_ENCRYPTION_KEY|NEXTAUTH_SECRET)=' .env) &&
kubectl --namespace lynxprompt create secret generic lynxprompt5 --from-env-file=/dev/stdin <<EOF &&
$SECRETS
EOF
helm repo update lynxprompt &&
helm install lynxprompt5 lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set replicaCount=0 --set ingress.enabled=false --wait &&
kubectl --namespace lynxprompt exec -i statefulset/lynxprompt5-postgresql -- pg_restore -U lynxprompt -d lynxprompt --single-transaction --exit-on-error --no-acl < lynxprompt.dump &&
helm upgrade lynxprompt5 lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set ingress.enabled=false --set task=migrate --wait --wait-for-jobs
```

If only the last command fails, run that one again. The data is already in the database.

If 4.x has an ingress, it uses the same host name. Save it in case you go back, and remove it:

```
kubectl --namespace lynxprompt get ingress lynxprompt -o yaml > old-ingress.part &&
mv old-ingress.part old-ingress.yaml &&
kubectl --namespace lynxprompt delete ingress lynxprompt
```

Then open version 5. First make sure that its other secrets, such as `SMTP_PASSWORD`, are in the Secret:

```
helm upgrade lynxprompt5 lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

### Go back to 4.x

Use as many replicas as you had. Leave out the second command when 4.x had no ingress:

```
helm uninstall lynxprompt5 --namespace lynxprompt --wait &&
kubectl --namespace lynxprompt apply -f old-ingress.yaml &&
kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=1
```

What people saved in version 5 is not in 4.x. It stays in the volume claim of version 5. So once others use version 5, fix problems there instead of going back.

### Clean up

After 14 days, if nobody misses anything, remove the old release and its volume claims. On your computer, `copy`, `exports.tar` and `old-ingress.yaml` go too. This removes the installation that made the import, with its data:

```
docker compose -f compose.yml -f compose.upgrade.yml --profile instance down --volumes
```

# Kubernetes

The Helm chart installs the server and, unless you bring your own, one PostgreSQL. You need Helm 3.14 or newer and a cluster with a default storage class.

Coming from chart 0.x, which runs LynxPrompt 4.x? Start at [From chart 0.x](#from-chart-0x).

## Install

Make the Secret first. Its keys are names of [settings](configuration.md):

```sh
kubectl create namespace lynxprompt &&
kubectl --namespace lynxprompt create secret generic lynxprompt --from-env-file=/dev/stdin <<EOF
DB_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DATA_ENCRYPTION_KEY=$(openssl rand -hex 32)
NEXTAUTH_SECRET=$(openssl rand -hex 32)
EOF
```

Show the key, and **copy it to a safe place now**:

```sh
kubectl --namespace lynxprompt get secret lynxprompt -o go-template='{{base64decode .data.DATA_ENCRYPTION_KEY}}{{"\n"}}'
```

The contents in the database are sealed with it. If you lose it, nobody can read them again, and no backup helps.

Write `values.yaml`:

```yaml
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

- `trustedProxy` counts the ingress too. [Behind a proxy](configuration.md#behind-a-proxy) says why the number matters.
- `prompts-example-com` is the Secret with your certificate, made by you or by cert-manager.
- Secrets such as `SMTP_PASSWORD` belong in the Secret. The chart refuses them in `settings`.
- For your own PostgreSQL, set `database.bundled: false`. The Secret then has `DATABASE_URL` and `DATABASE_OWNER_URL` in place of the two passwords: see [two logins](configuration.md#the-database-and-the-disk).
- `database.size` counts at the first install only. The default has room for all that accounts may store.
- All values are in [values.yaml](https://github.com/GeiserX/LynxPrompt/blob/main/charts/lynxprompt/values.yaml).

Make the database ready, once. Then start the server:

```sh
helm repo add lynxprompt https://geiserx.github.io/LynxPrompt &&
helm install lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=fresh --wait --wait-for-jobs &&
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

With `task`, the chart runs one [command](configuration.md#commands) as a Job. While `fresh`, `migrate` or `rewrap` runs, there is no server.

If the very first install fails before it made the Deployment, `helm upgrade` cannot tell the release from 4.x. Run `helm uninstall lynxprompt --namespace lynxprompt`, and install again. Your Secret and the volume of the database stay. Never uninstall a release of 4.x this way: its uploads would go with it.

When a task fails, its log says why:

```sh
kubectl --namespace lynxprompt logs --selector app.kubernetes.io/component=task
```

And this is the log of the server:

```sh
kubectl --namespace lynxprompt logs deployment/lynxprompt
```

`helm uninstall` keeps the volume claim of the database, and your Secret. A new release with the same name opens that data again.

## Update

Make [a backup](#back-up) first. This stops the server, runs `migrate` with the new chart, and starts again:

```sh
kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=0 &&
kubectl --namespace lynxprompt wait --for=delete pod --selector app.kubernetes.io/instance=lynxprompt,app.kubernetes.io/component=web --timeout=120s &&
helm repo update lynxprompt &&
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=migrate --wait --wait-for-jobs &&
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

When `migrate` stops, it has changed nothing, and the server stays stopped. Do not go back to an older chart after an update.

The account that runs Helm needs the right to `list` Deployments in the namespace. With it the chart looks whether the release is version 5. Rendering alone does not see the cluster, as in `helm template`, `helm diff` or Argo CD. So look at the upgrade with `helm upgrade --dry-run=server`, and never point a 4.x release in Argo CD to this chart.

Always give Helm your `values.yaml`. With `--reuse-values`, a new chart does not get its new defaults.

## Back up

[Backup and restore](backup.md) says what to keep, and why the key belongs in a place of its own. This dumps the bundled database:

```sh
(umask 077; kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump)
```

To restore it, make a new release as in [Install version 5 next to 4.x](#install-version-5-next-to-4x), with the key that belongs to the dump.

## Change the key

[Change the key](backup.md#change-the-key) says when, and what happens to your backups. Make one now, and no other until the end.

1. Stop the server, and put a new key into the Secret next to the old one:

    ```sh
    kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=0 &&
    kubectl --namespace lynxprompt wait --for=delete pod --selector app.kubernetes.io/instance=lynxprompt,app.kubernetes.io/component=web --timeout=120s &&
    KEYS=$(kubectl --namespace lynxprompt get secret lynxprompt -o jsonpath='{.data.DATA_ENCRYPTION_KEY_PREVIOUS}:{.data.DATA_ENCRYPTION_KEY}') &&
    echo "$KEYS" | grep -q '^:.' &&
    NEW_KEY=$(openssl rand -hex 32) &&
    kubectl --namespace lynxprompt patch secret lynxprompt --patch-file=/dev/stdin <<EOF
    {"data": {"DATA_ENCRYPTION_KEY_PREVIOUS": "${KEYS#:}"}, "stringData": {"DATA_ENCRYPTION_KEY": "$NEW_KEY"}}
    EOF
    ```

    Copy the new key to its safe place too. If the block stops without a message, another change is not done yet. Go on with step 2.

2. Seal everything again, take the old key out, and start:

    ```sh
    helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=rewrap --wait --wait-for-jobs &&
    kubectl --namespace lynxprompt patch secret lynxprompt --type=json --patch '[{"op": "remove", "path": "/data/DATA_ENCRYPTION_KEY_PREVIOUS"}]' &&
    helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
    ```

## From chart 0.x

Chart 1.0 does not replace a release of chart 0.x. `helm upgrade` stops before it changes anything. You install version 5 as a second release, and bring the data over with Docker on your own computer.

Read [the upgrade guide](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md) first. It says what changes. Its step 1 prepares a folder with `.env`: do that, and stay in the folder. Here the old release has the name `lynxprompt`, in the namespace `lynxprompt`.

### Freeze 4.x and copy it

This takes the place of step 2 of the guide. Note how many replicas your old deployment has, for the way back.

```sh
kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=0 &&
kubectl --namespace lynxprompt wait --for=delete pod --selector app.kubernetes.io/instance=lynxprompt,app.kubernetes.io/component=web --timeout=120s &&
echo "IMPORT_CUTOVER_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> .env &&
rm -rf copy && mkdir copy &&
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt > copy/app.dump &&
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt_users > copy/users.dump
```

The uploads are in the volume claim `lynxprompt-uploads`. Read them through a small pod:

```sh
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

```sh
kubectl --namespace lynxprompt wait --for=condition=Ready pod/old-uploads --timeout=120s &&
kubectl --namespace lynxprompt exec old-uploads -- tar -C /uploads -cf - . > copy/uploads.tar &&
mkdir -m 755 copy/uploads &&
tar -C copy/uploads -xpf copy/uploads.tar &&
rm copy/uploads.tar &&
kubectl --namespace lynxprompt delete pod old-uploads
```

### Import on your computer

Do step 3 of the guide, and save the exports as in step 5. Then dump the new database:

```sh
docker compose exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump
```

### Install version 5 next to 4.x

Write `values.yaml` as above, with `existingSecret: lynxprompt5`. The Secret gets the key that the import used. The database starts first, without a server. It takes the dump, and `migrate` makes the login of the server:

```sh
SECRETS=$(grep -E '^(DB_PASSWORD|DB_OWNER_PASSWORD|DATA_ENCRYPTION_KEY|NEXTAUTH_SECRET)=' .env) &&
kubectl --namespace lynxprompt create secret generic lynxprompt5 --from-env-file=/dev/stdin <<EOF &&
$SECRETS
EOF
helm repo update lynxprompt &&
helm install lynxprompt5 lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set replicaCount=0 --set ingress.enabled=false --wait &&
kubectl --namespace lynxprompt exec -i statefulset/lynxprompt5-postgresql -- pg_restore -U lynxprompt -d lynxprompt --single-transaction --exit-on-error --no-acl < lynxprompt.dump &&
helm upgrade lynxprompt5 lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set ingress.enabled=false --set task=migrate --wait --wait-for-jobs
```

An ingress of 4.x has the same host name. Save it for the way back, and remove it:

```sh
kubectl --namespace lynxprompt get ingress lynxprompt -o yaml > old-ingress.part &&
mv old-ingress.part old-ingress.yaml &&
kubectl --namespace lynxprompt delete ingress lynxprompt
```

Then open version 5. Its secrets, such as `SMTP_PASSWORD`, have to be in the Secret by now:

```sh
helm upgrade lynxprompt5 lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

### Go back to 4.x

Use as many replicas as you had. Leave out the second command when 4.x had no ingress:

```sh
helm uninstall lynxprompt5 --namespace lynxprompt --wait &&
kubectl --namespace lynxprompt apply -f old-ingress.yaml &&
kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=1
```

What people saved in version 5 does not come along. It stays in its volume claim. So once others use version 5, solve a problem there instead of going back.

### Tidy up

After 14 days, when nobody misses anything, remove the old release and its volume claims. On your computer, `copy`, `exports.tar` and `old-ingress.yaml` go too. This removes the installation that made the import, with its data:

```sh
docker compose -f compose.yml -f compose.upgrade.yml --profile instance down --volumes
```

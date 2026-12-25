# Kubernetes

The Helm chart installs the server and, unless you bring your own, one PostgreSQL. You need Helm 3.14 or newer and a cluster with a default storage class.

Coming from chart 0.x, which runs LynxPrompt 4.x? Start at [From chart 0.x](#from-chart-0x).

## Install

Make the Secret first. Its keys are names of [settings](configuration.md):

```sh
kubectl create namespace lynxprompt
kubectl --namespace lynxprompt create secret generic lynxprompt \
  --from-literal=DB_PASSWORD="$(openssl rand -hex 24)" \
  --from-literal=DATA_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  --from-literal=NEXTAUTH_SECRET="$(openssl rand -hex 32)"
kubectl --namespace lynxprompt get secret lynxprompt -o jsonpath='{.data.DATA_ENCRYPTION_KEY}' | base64 -d
```

The last line prints `DATA_ENCRYPTION_KEY`. **Copy it to a safe place now.** The contents in the database are sealed with it. If you lose it, nobody can read them again, and no backup helps.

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
```

- `trustedProxy` counts the ingress too. [Behind a proxy](configuration.md#behind-a-proxy) says why the number matters.
- Secrets such as `SMTP_PASSWORD` belong in the Secret. The chart refuses them in `settings`.
- For your own PostgreSQL, set `database.bundled: false`, and put `DATABASE_URL` into the Secret.
- All values are in [values.yaml](https://github.com/GeiserX/LynxPrompt/blob/main/charts/lynxprompt/values.yaml).

Make the database ready, once. Then start the server:

```sh
helm repo add lynxprompt https://geiserx.github.io/LynxPrompt
helm install lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=fresh --wait --wait-for-jobs
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

With `task`, the chart runs one [command](configuration.md#commands) as a Job. While `fresh` or `migrate` runs, there is no server.

When something fails, these say why:

```sh
kubectl --namespace lynxprompt logs --selector app.kubernetes.io/component=task
kubectl --namespace lynxprompt logs deployment/lynxprompt
```

## Update

Make [a backup](#back-up-and-change-the-key) first. Then run `migrate` with the new chart, and start the server:

```sh
helm repo update lynxprompt
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=migrate --wait --wait-for-jobs
helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

## Back up and change the key

[Backup and restore](backup.md) says what to keep, and why the key belongs in a place of its own. This dumps the bundled database:

```sh
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump
```

To change the key:

1. Put the old key into the Secret as `DATA_ENCRYPTION_KEY_PREVIOUS`, and the new one as `DATA_ENCRYPTION_KEY`.
2. Restart the server, and run the task `rewrap`:

    ```sh
    kubectl --namespace lynxprompt rollout restart deployment/lynxprompt
    kubectl --namespace lynxprompt rollout status deployment/lynxprompt
    helm upgrade lynxprompt lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set task=rewrap --wait --wait-for-jobs
    ```

3. When the log of the task shows `"ready": true`, remove the old key from the Secret, and restart the server again.

## From chart 0.x

Chart 1.0 does not replace a release of chart 0.x. `helm upgrade` stops before it changes anything. You install version 5 as a second release, and bring the data over with Docker on your own computer.

Read [the upgrade guide](https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md) first. It says what changes. Its step 1 prepares a folder with `.env`: do that, and stay in the folder. Here the old release has the name `lynxprompt`, in the namespace `lynxprompt`.

### Freeze 4.x and copy it

This takes the place of steps 2 and 3 of the guide:

```sh
kubectl --namespace lynxprompt scale deployment/lynxprompt --replicas=0
echo "IMPORT_CUTOVER_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> .env
kubectl --namespace lynxprompt exec statefulset/lynxprompt-postgresql -- pg_dump -U lynxprompt -Fc lynxprompt > copy/app.dump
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
  containers:
    - name: sh
      image: postgres:18.6-alpine3.23
      command: ["sleep", "3600"]
      volumeMounts:
        - name: uploads
          mountPath: /uploads
          readOnly: true
  volumes:
    - name: uploads
      persistentVolumeClaim:
        claimName: lynxprompt-uploads
EOF
kubectl --namespace lynxprompt wait --for=condition=Ready pod/old-uploads --timeout=120s
mkdir copy/uploads
kubectl --namespace lynxprompt exec old-uploads -- tar -C /uploads -cf - . | tar -C copy/uploads -xf -
kubectl --namespace lynxprompt delete pod old-uploads
```

### Import on your computer

Do step 4 of the guide, and save the exports as in step 6. Then dump the new database:

```sh
docker compose exec -T postgres pg_dump -U lynxprompt -Fc lynxprompt > lynxprompt.dump
```

### Install version 5 next to 4.x

Write `values.yaml` as above, with `existingSecret: lynxprompt5`. The Secret gets the key that the import used. The database starts first, without a server:

```sh
kubectl --namespace lynxprompt create secret generic lynxprompt5 \
  --from-literal=DB_PASSWORD="$(sed -n 's/^DB_PASSWORD=//p' .env)" \
  --from-literal=DATA_ENCRYPTION_KEY="$(sed -n 's/^DATA_ENCRYPTION_KEY=//p' .env)" \
  --from-literal=NEXTAUTH_SECRET="$(sed -n 's/^NEXTAUTH_SECRET=//p' .env)"
helm repo update lynxprompt
helm install lynxprompt5 lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --set replicaCount=0 --set ingress.enabled=false --wait
kubectl --namespace lynxprompt exec -i statefulset/lynxprompt5-postgresql -- pg_restore -U lynxprompt -d lynxprompt --exit-on-error < lynxprompt.dump
```

An ingress of 4.x has the same host name. Save it for the way back, and remove it. Then open version 5:

```sh
kubectl --namespace lynxprompt get ingress lynxprompt -o yaml > old-ingress.yaml
kubectl --namespace lynxprompt delete ingress lynxprompt
helm upgrade lynxprompt5 lynxprompt/lynxprompt --namespace lynxprompt --values values.yaml --wait
```

**To go back**, run `helm uninstall lynxprompt5`, `kubectl apply -f old-ingress.yaml`, and scale `deployment/lynxprompt` to 1. After 14 days, remove the old release, its volume claims, `copy` and the dumps.

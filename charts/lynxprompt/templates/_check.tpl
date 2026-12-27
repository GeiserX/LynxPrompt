{{/*
Everything that stops an install or an upgrade. The Deployment includes it, and
Helm renders every file before it changes anything in the cluster.
*/}}
{{- define "lynxprompt.check" -}}
{{- $guide := "LynxPrompt 5 is a new installation next to 4.x (chart 0.x), and an upgrade in place would lose data. Nothing was changed. The way: https://github.com/GeiserX/LynxPrompt/blob/main/UPGRADING.md" -}}
{{- /* An upgrade needs a Deployment of this release that a chart of version 5 made. Names can change between two revisions, so it goes by the owner.
A cluster always answers with a list, also an empty one. Without a list there is no cluster, as in `helm template`, and nothing to replace. */ -}}
{{- $seen := dict -}}
{{- if .Release.IsUpgrade -}}
{{- $seen = lookup "apps/v1" "Deployment" .Release.Namespace "" -}}
{{- end -}}
{{- if $seen -}}
{{- $five := false -}}
{{- range $seen.items -}}
{{- $chart := dig "metadata" "labels" "helm.sh/chart" "" . -}}
{{- if and (eq (dig "metadata" "annotations" "meta.helm.sh/release-name" "" .) $.Release.Name) (regexMatch "^lynxprompt-[1-9]" $chart) -}}
{{- $five = true -}}
{{- end -}}
{{- end -}}
{{- if not $five -}}
{{- fail (printf "The cluster shows no LynxPrompt 5 in the release %s, so it can be 4.x. %s Only when a first install of version 5 failed, and 4.x never had this release name: run helm uninstall and install again. Your Secret and the volume of the database stay." .Release.Name $guide) -}}
{{- end -}}
{{- end -}}
{{- $gone := dict
  "ai" "the AI features are gone"
  "app" "url and settings"
  "auth" "existingSecret and settings"
  "oauth" "existingSecret and settings"
  "turnstile" "existingSecret and settings"
  "analytics" "settings"
  "smtp" "existingSecret and settings"
  "postgresql" "database"
  "externalDatabase" "database.bundled=false, and DATABASE_URL and DATABASE_OWNER_URL in the Secret"
  "waitForDatabase" "not needed"
  "persistence" "version 5 stores no uploads"
  "extraEnv" "settings"
  "extraEnvFrom" "existingSecret"
  "strategy" "the chart sets it"
  "startupProbe" "the chart sets it"
  "livenessProbe" "the chart sets it"
  "readinessProbe" "the chart sets it"
  "podSecurityContext" "the chart sets it"
  "securityContext" "the chart sets it" -}}
{{- $known := list "url" "trustedProxy" "existingSecret" "settings" "task" "image" "imagePullSecrets" "replicaCount" "database" "tmpSize" "service" "ingress" "resources" "podDisruptionBudget" "serviceAccount" "podAnnotations" "podLabels" "extraVolumes" "extraVolumeMounts" "nodeSelector" "tolerations" "affinity" "nameOverride" "fullnameOverride" "global" -}}
{{- $found := list -}}
{{- range $name := keys .Values | sortAlpha -}}
{{- if hasKey $gone $name -}}
{{- $found = append $found (printf "%s (now: %s)" $name (get $gone $name)) -}}
{{- else if not (has $name $known) -}}
{{- fail (printf "This chart has no value %s. values.yaml lists them all." $name) -}}
{{- end -}}
{{- end -}}
{{- if $found -}}
{{- fail (printf "These values are of chart 0.x: %s. %s" (join ", " $found) $guide) -}}
{{- end -}}
{{- range $name := keys .Values.database | sortAlpha -}}
{{- if not (has $name (list "bundled" "image" "size" "storageClass" "resources")) -}}
{{- fail (printf "This chart has no value database.%s. values.yaml lists them all." $name) -}}
{{- end -}}
{{- end -}}
{{- $coming := printf "If you come from chart 0.x: %s" $guide -}}
{{- if not (regexMatch "^https?://[^/]+/?$" (toString .Values.url)) -}}
{{- fail (printf "Set url to the address that people open, such as https://prompts.example.com. %s" $coming) -}}
{{- end -}}
{{- if not (regexMatch "^([0-9]+|cloudflare)$" (toString .Values.trustedProxy)) -}}
{{- fail "Set trustedProxy to the number of reverse proxies in front, the ingress included, or to 0 for none, or to cloudflare. A wrong number lets people escape the rate limits, or makes all share one." -}}
{{- end -}}
{{- if not .Values.existingSecret -}}
{{- fail "Set existingSecret to the name of a Secret with DATA_ENCRYPTION_KEY, NEXTAUTH_SECRET, and both DB_PASSWORD and DB_OWNER_PASSWORD, or both DATABASE_URL and DATABASE_OWNER_URL. docs/kubernetes.md has the command that makes it." -}}
{{- end -}}
{{- range $name := keys .Values.settings | sortAlpha -}}
{{- if has $name (list "NEXTAUTH_URL" "APP_URL" "TRUSTED_PROXY" "PORT" "HOSTNAME" "TMPDIR" "PGPASSWORD" "NODE_OPTIONS" "NODE_TLS_REJECT_UNAUTHORIZED") -}}
{{- fail (printf "The chart sets %s itself. Remove it from settings." $name) -}}
{{- end -}}
{{- if regexMatch "(_KEY|_KEY_PREVIOUS|_SECRET|_PASSWORD)$|^DATABASE_|^IMPORT_.*_URL$" $name -}}
{{- if ne $name "NEXT_PUBLIC_TURNSTILE_SITE_KEY" -}}
{{- fail (printf "%s is a secret. Put it into the Secret that existingSecret names, not into settings." $name) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if not (regexMatch "^(|fresh|migrate|rewrap|admin [A-Za-z0-9_-]+)$" (toString .Values.task)) -}}
{{- fail "task is one of fresh, migrate, rewrap, or admin and an account id." -}}
{{- end -}}
{{- end }}

{{/*
Expand the name of the chart.
*/}}
{{- define "lynxprompt.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "lynxprompt.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "lynxprompt.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "lynxprompt.labels" -}}
helm.sh/chart: {{ include "lynxprompt.chart" . }}
{{ include "lynxprompt.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "lynxprompt.selectorLabels" -}}
app.kubernetes.io/name: {{ include "lynxprompt.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
Selector labels for the web deployment.
*/}}
{{- define "lynxprompt.webSelectorLabels" -}}
{{ include "lynxprompt.selectorLabels" . }}
app.kubernetes.io/component: web
{{- end }}

{{/*
Selector labels for PostgreSQL.
*/}}
{{- define "lynxprompt.postgresqlSelectorLabels" -}}
{{ include "lynxprompt.selectorLabels" . }}
app.kubernetes.io/component: postgresql
{{- end }}

{{/*
Create the name of the service account to use
*/}}
{{- define "lynxprompt.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "lynxprompt.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/*
Whether a task stands in for the server. Only `admin` runs next to it.
*/}}
{{- define "lynxprompt.serverRests" -}}
{{- if has (toString .Values.task) (list "fresh" "migrate" "rewrap") }}true{{ end }}
{{- end }}

{{/*
What the pods of the server and of a task have in common.
*/}}
{{- define "lynxprompt.podSettings" -}}
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
serviceAccountName: {{ include "lynxprompt.serviceAccountName" . }}
automountServiceAccountToken: false
securityContext:
  runAsNonRoot: true
  runAsUser: 1001
  runAsGroup: 1001
  fsGroup: 1001
  seccompProfile:
    type: RuntimeDefault
volumes:
  - name: tmp
    emptyDir:
      sizeLimit: {{ .Values.tmpSize }}
  {{- with .Values.extraVolumes }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
{{- with .Values.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{- define "lynxprompt.lockedDown" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop:
    - ALL
{{- end }}

{{/*
What the containers of the server and of a task have in common. Only a task gets
the owner of the tables, with `asOwner`: the Secret holds that login too, so for
the server it is empty here.
*/}}
{{- define "lynxprompt.containerSettings" -}}
image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
imagePullPolicy: {{ .Values.image.pullPolicy }}
securityContext:
  {{- include "lynxprompt.lockedDown" . | nindent 2 }}
envFrom:
  - secretRef:
      name: {{ .Values.existingSecret }}
env:
  - name: NEXTAUTH_URL
    value: {{ .Values.url | quote }}
  - name: TRUSTED_PROXY
    value: {{ .Values.trustedProxy | toString | quote }}
  - name: TMPDIR
    value: /data/tmp
  - name: NODE_OPTIONS
    value: --use-openssl-ca
  - name: NODE_TLS_REJECT_UNAUTHORIZED
    value: "1"
  {{- $address := printf "%s-postgresql:5432/lynxprompt" (include "lynxprompt.fullname" .) }}
  {{- if .Values.database.bundled }}
  - name: DATABASE_URL
    value: postgresql://lynxprompt_server@{{ $address }}
  - name: PGPASSWORD
    valueFrom:
      secretKeyRef:
        name: {{ .Values.existingSecret }}
        key: {{ ternary "DB_OWNER_PASSWORD" "DB_PASSWORD" (default false .asOwner) }}
  {{- end }}
  {{- if not .asOwner }}
  - name: DATABASE_OWNER_URL
    value: ""
  - name: DB_OWNER_PASSWORD
    value: ""
  {{- else if .Values.database.bundled }}
  - name: DATABASE_OWNER_URL
    value: postgresql://lynxprompt@{{ $address }}
  - name: DB_PASSWORD
    valueFrom:
      secretKeyRef:
        name: {{ .Values.existingSecret }}
        key: DB_PASSWORD
  {{- end }}
  {{- range $name, $value := .Values.settings }}
  - name: {{ $name }}
    # Helm reads a large number as 1.5e+09. JSON writes its digits, and keeps a fraction
    value: {{ ternary (toJson $value) (toString $value) (kindIs "float64" $value) | quote }}
  {{- end }}
volumeMounts:
  - name: tmp
    mountPath: /data/tmp
  {{- with .Values.extraVolumeMounts }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
resources:
  {{- toYaml .Values.resources | nindent 2 }}
{{- end }}

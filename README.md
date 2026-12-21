# Bartlized Paperless

Paperless-ngx with PostgreSQL and Redis on K3s. The package initializes or restores its own data, captures backups after work has settled, and runs supported native migrations. Keycloak and Bartlized Restic are optional; compatible external OIDC and HTTPS Restic services work too.

| Task                                               | Start here                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install a new instance                             | [Package and target](#package-and-target), then follow the installation sections through [Install and verify](#install-and-verify).                                                                                                                                                                  |
| Operate an installed instance                      | [Resume an existing deployment](#resume-an-existing-deployment), then [check status](#verify-runtime-state), [stop, start or restart](#stop-start-and-restart), [change configuration](#apply-changes-to-a-running-deployment), or [manage identity and client trust](#oidc-mfa-and-token-recovery). |
| Back up or check whether originals can be released | [Capture, publication and retry](#capture-publication-and-retry) and [Source retention](#source-retention).                                                                                                                                                                                          |
| Recover, upgrade or retire                         | [Recovery and replacement upgrade](#recovery-and-replacement-upgrade), [resume interrupted recovery](#resume-an-interrupted-recovery), or [remove the release](#remove-the-release).                                                                                                                 |
| Check what is supported or proven                  | [State boundary](#state-boundary), [Configuration reference and qualification](#configuration-reference-and-qualification) and [Maintainer procedures and evidence](#maintainer-procedures-and-evidence).                                                                                            |

Use direnv-hooked Bash on the workstation. Keep tracing off and stop on a failed command. Inspect partial results before continuing; creation is not a repair or replay procedure.

## Package and target

The target runs Paperless 3.3.1, PostgreSQL 17.6, Redis 8.2.1 and Restic 0.19.1 with API `paperless.bartl.sh/v1alpha2`. Replace on independent storage to upgrade. In-place upgrades and adoption of predecessor Kubernetes resources are not supported. Use complete format-2 database/file backups from Paperless **3.3.0 or 3.3.1**; other versions, downgrades and format-1 document exports are refused. Format-1 exports omit workflow execution history. See [State boundary](#state-boundary) for what the backup includes and how the migration works.

- **Workstation and access:** Prepare the [operator tools](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#check-the-workstation). Use an existing version-1 installation record with complete cluster/resource references and retained access.
- **Cluster and storage:** Use Linux amd64 single-node K3s with enforced NetworkPolicy, Traefik in `kube-system`, and four ReadWriteOnce local-path claims. Storage must support POSIX permissions, locks, atomic rename and fsync. [Base](https://github.com/bartlapp/base-k3s/blob/main/README.md) supplies this profile. Use one namespace containing only the `paperless` release. The profile uses one application container and one Celery worker/thread; HA and multi-node RWO placement are not supported. Native setup needs root; ordinary services run as UID 1000.
- **HTTPS and workflows:** Supply a namespace-local TLS Secret; the chart does not issue certificates. API/browser intake and native metadata assignment are covered. Mail polling, remote OCR/AI, custom scripts and workflows with external effects require separate qualification. Do not override `DJANGO_SETTINGS_MODULE` or the controller-owned database, broker or concurrency settings. Paperless-local MFA is not qualified.

Before relying on the service, agree allowed interruption and data loss, source retirement, backup protection and retention, staging headroom and who handles alerts. Name the records-review owner and retain evidence of later deletion, hold and access decisions independently of the source. [Routine captures](#capture-publication-and-retry) interrupt all HTTP access and do not prune retained points automatically. If provider TOTP is selected, include a fresh login in acceptance.

## Select cluster access and obtain the release

In the workstation shell, use the installation's existing `WORK_DIR`, `VALUES`, `CLUSTER_ID` and `KUBE_CONTEXT`. Keep the selected cluster; never inherit another target's kubeconfig. For equivalent externally supplied K3s, follow [supplied cluster access](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#use-supplied-cluster-access); no Hetzner machine records are needed.

```bash
cd "$WORK_DIR/clusters/$CLUSTER_ID"
```

At the next prompt, resolve the latest stable chart once. Use the procedure and release record matching that version. The interface checks stop before you write configuration or create cluster resources. For an unpublished candidate, use [Candidate custody and publication](#candidate-custody-and-publication) instead.

```bash
set -euo pipefail
umask 077
kubectl --context "$KUBE_CONTEXT" get nodes,storageclass
mkdir -p "$WORK_DIR/packages"
CHART_STAGE=$(mktemp -d "$WORK_DIR/packages/.paperless.XXXXXX")
helm pull oci://ghcr.io/bartlapp/bartl-paperless --untar --untardir "$CHART_STAGE"
export PACKAGE_VERSION
PACKAGE_VERSION=$(helm show chart "$CHART_STAGE/bartl-paperless" | yq -er '.version')
printf 'Release and matching procedure: https://github.com/bartlapp/bartl-paperless/releases/tag/v%s\n' "$PACKAGE_VERSION"
yq -e '.spec.versions[] | select(.name == "v1alpha2" and .served == true) |
  .schema.openAPIV3Schema.properties.spec.properties.running.type == "boolean"' \
  "$CHART_STAGE/bartl-paperless/crds/paperlessapplications.yaml" >/dev/null || {
  printf '%s\n' 'Stop: latest stable does not provide the lifecycle interface required by this procedure. Use its matching procedure; stable delivery of the maintained interface is required to continue here.' >&2
  exit 1
}
jq -e '.definitions.service.properties | type == "object" and (has("tls") | not)' \
  "$CHART_STAGE/bartl-paperless/interface.schema.json" >/dev/null || {
  printf '%s\n' 'Stop: selected chart does not provide the Secret-only TLS interface required by this procedure. Use its matching prior procedure; do not continue installation here.' >&2
  exit 1
}
```

Record the chart and version. Retain the matching procedure and evidence from its release record, including documentation corrections issued without new runtime artifacts. Use that recorded artifact on resumption; do not resolve latest mid-operation. Keep the immutable chart/images, configuration and protected inputs independently obtainable. The local chart cache is disposable.

## Configure a new deployment

Choose unused deployment and service keys and a fresh namespace. Reuse a package key only when its recorded chart and version match the acquired artifact; otherwise choose an unused package key. These assignments preserve unrelated installation entries. A replacement must retain the original instance instead.

```bash
{
export DEPLOYMENT=paperless
export INSTANCE=paperless
export NS=paperless-blue
export RELEASE=paperless
export PACKAGE=paperless
yq -e '.packages[strenv(PACKAGE)] == null or
  (.packages[strenv(PACKAGE)].version == strenv(PACKAGE_VERSION) and
   .packages[strenv(PACKAGE)].chart == "oci://ghcr.io/bartlapp/bartl-paperless")' "$VALUES" >/dev/null
yq -e '.deployments[strenv(DEPLOYMENT)] == null' "$VALUES" >/dev/null
yq -e '.services[strenv(INSTANCE)] == null' "$VALUES" >/dev/null
yq -i '
  .deployments[strenv(DEPLOYMENT)] = {
    "instance": strenv(INSTANCE), "cluster": strenv(CLUSTER_ID),
    "namespace": strenv(NS), "release": strenv(RELEASE), "package": strenv(PACKAGE)
  } |
  .services[strenv(INSTANCE)] = {} |
  .packages[strenv(PACKAGE)] = (.packages[strenv(PACKAGE)] // {
    "version": strenv(PACKAGE_VERSION), "chart": "oci://ghcr.io/bartlapp/bartl-paperless"
  })
' "$VALUES"
DEPLOYMENT_DIR="$WORK_DIR/clusters/$CLUSTER_ID/applications/$INSTANCE"
CLUSTER_ENV=../../.envrc
if [ "$DEPLOYMENT" != "$INSTANCE" ]; then
  DEPLOYMENT_DIR="$DEPLOYMENT_DIR/deployments/$DEPLOYMENT"
  CLUSTER_ENV=../../../../.envrc
fi
mkdir -p "$DEPLOYMENT_DIR" "$WORK_DIR/packages/$PACKAGE"
(
  set -o noclobber
  printf 'source_env %s\nload_deployment "%s"\n' "$CLUSTER_ENV" "$DEPLOYMENT" > "$DEPLOYMENT_DIR/.envrc"
)
if [ ! -d "$WORK_DIR/packages/$PACKAGE/$PACKAGE_VERSION" ]; then
  mv "$CHART_STAGE/bartl-paperless" "$WORK_DIR/packages/$PACKAGE/$PACKAGE_VERSION"
fi
rm -r "$CHART_STAGE"
direnv allow "$DEPLOYMENT_DIR"
cd "$DEPLOYMENT_DIR"
}
```

At the next prompt, direnv loads the deployment and chart path. Set any hostname, claim, TLS or backup schedule/time-zone overrides under the service entry just created; do not precreate it. Render the connection declarations, then use them to prepare TLS, storage and any optional dependencies. Runtime `running` and `replicas` belong only to the application resource.

```bash
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
mkdir -p "$INSTALL_DIR/protected"
kubectl --context "$KUBE_CONTEXT" get nodes,storageclass
kubectl --context "$KUBE_CONTEXT" create namespace "$NS"
```

Declarations show endpoints, credential bindings, optional OIDC/backup requests and claims. They do not issue credentials or create dependencies.

Create the four declared claims. Adjust the capacities once before this block; staging must hold retained database/file captures and failed-publication headroom, not merely one point:

```bash
for entry in storage:10Gi database:5Gi broker:1Gi staging:20Gi; do
  role=${entry%:*}; size=${entry#*:}
  name=$(ROLE="$role" yq -er '.storage.claims[strenv(INSTANCE)][strenv(ROLE)].claimName' "$INSTALL_DIR/paperless-connections.yaml")
  kubectl --context "$KUBE_CONTEXT" -n "$NS" create -f - <<EOF
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: $name
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: $size
EOF
done
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc
```

`WaitForFirstConsumer` claims may remain Pending until scheduling. Recovery keeps the logical instance and claim names, but uses an independent namespace and PVCs.

## DNS and external TLS

Inspect the selected ingress address. Create or update only the authorized hostname's DNS assignment and resolve any conflicting AAAA record.

```bash
kubectl --context "$KUBE_CONTEXT" -n kube-system get service traefik -o wide
INGRESS_IPV4=$(kubectl --context "$KUBE_CONTEXT" -n kube-system get service traefik \
  -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
printf '%s\n' "$PAPERLESS_HOST"
dig "$PAPERLESS_HOST" A +trace
dig @1.1.1.1 +short "$PAPERLESS_HOST" A
dig @8.8.8.8 +short "$PAPERLESS_HOST" A
```

For hosting.de, set `DNS_HOST="$PAPERLESS_HOST"` and `DNS_IPV4="$INGRESS_IPV4"` (or use the independently supplied ingress address). Follow Base's [initial service-DNS procedure](https://github.com/bartlapp/base-k3s/blob/main/README.md#prepare-service-dns) with the authorized zone and separate operator credential, then return for TLS. For other providers, use their native interface with the same ownership boundaries. Before production activation, require authoritative and public answers that reach this ingress. Certificate preparation does not need a published route.

### Prepare the TLS Secret

Prepare the certificate before installing Paperless, including on an isolated recovery target with ingress disabled. The namespace already exists. Read the hostname and Secret binding from the selected chart's declarations:

```bash
export TLS_HOST TLS_SECRET
TLS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
TLS_SECRET=$(yq -er '.credentials.bindings[strenv(INSTANCE)].tls.secretName' "$INSTALL_DIR/paperless-connections.yaml")
```

For automated issuance and renewal, complete Base's [DNS-01 issuer preparation](https://github.com/bartlapp/base-k3s/blob/main/docs/k3s.md#prepare-dns-01-issuance) once per cluster. Then follow [Prepare an application certificate](https://github.com/bartlapp/base-k3s/blob/main/docs/k3s.md#prepare-an-application-certificate) in this workstation shell with `KUBE_CONTEXT`, `NS`, `TLS_HOST` and `TLS_SECRET` set. Wait for the Secret. Diagnose any delay there before continuing; do not reinstall Paperless to fix issuance.

Alternatively, supply an independently issued certificate and key covering `TLS_HOST`; this path does not require cert-manager:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" create secret tls "$TLS_SECRET" \
  --cert="$INSTALL_DIR/tls/fullchain.pem" --key="$INSTALL_DIR/tls/key.pem"
```

Keep this Secret independent of the application lifecycle; Traefik adopts certificate updates. No chart issuer setting is needed. Continue with optional dependencies for a new installation, or return to the recovery step that sent you here.

## Optional identity and backup

Use at most one OIDC path and one backup path. For OIDC, choose [External OIDC](#external-oidc) or [Compose with an existing Keycloak](#compose-with-an-existing-keycloak). For backup, select a repository and supply its credentials under [External backup inputs](#external-backup-inputs). Skip either dependency if not selected. Then [retain application inputs](#retain-application-inputs) or, without `pass`, [prepare application credentials directly](#prepare-application-credentials-and-configuration).

### External OIDC

For a compatible external provider, select its supplied issuer, then render the exact client/callback requirements:

```bash
export OIDC_ISSUER=https://login.example.org/realms/acme
yq -i '.services[strenv(INSTANCE)].oidc.issuer = strenv(OIDC_ISSUER)' "$VALUES"
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
yq '.oidc.requests[strenv(INSTANCE)]' "$INSTALL_DIR/paperless-connections.yaml"
```

Register the rendered client at the provider. With `pass`, select `INPUT_KEY=oidc-client-secret` at [Retain application inputs](#retain-application-inputs), then retain the issued value or import its supplied file. Without `pass`, retain the issued bytes independently. Both paths need the verified value without a newline at `$INSTALL_DIR/protected/oidc-client-secret`; do not generate a substitute. Continue with the selected backup path or application inputs.

### Compose with an existing Keycloak

Start with working Keycloak, including DNS, TLS and a verified login. Use the README matching its recorded version; its [release records](https://github.com/bartlapp/bartl-keycloak/releases) identify artifacts and limits. Paperless must not have a direct `oidc.issuer` override; this path selects Keycloak through `identityProvider`. Preparation requires an authorized current master-realm administrator with usable `admin-cli` password grant and no interactive required actions.

```bash
export KC_DEPLOYMENT="${KC_DEPLOYMENT:-keycloak}"
KC_INSTANCE=$(yq -er '.deployments[strenv(KC_DEPLOYMENT)].instance' "$VALUES")
KC_CLUSTER=$(yq -er '.deployments[strenv(KC_DEPLOYMENT)].cluster' "$VALUES")
KC_DIR="$WORK_DIR/clusters/$KC_CLUSTER/applications/$KC_INSTANCE"
if [ "$KC_DEPLOYMENT" != "$KC_INSTANCE" ]; then
  KC_DIR="$KC_DIR/deployments/$KC_DEPLOYMENT"
fi
export KC_INSTANCE
KC_CONNECTIONS="$KC_DIR/connections.yaml"
printf 'cd %q\n' "$KC_DIR"
```

Leave the Paperless shell open. In a separate direnv-hooked Bash terminal, run the printed `cd`, wait for the next prompt, then follow Keycloak's [Prepare the recorded chart for Helm operations](https://github.com/bartlapp/bartl-keycloak/blob/main/README.md#prepare-the-recorded-chart-for-helm-operations) in the matching README. It refreshes `KC_CONNECTIONS` without reinstalling Keycloak. Once it succeeds, return to the Paperless shell.

```bash
yq -i '.services[strenv(INSTANCE)].identityProvider = strenv(KC_INSTANCE)' "$VALUES"
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
KC_URL=$(yq -er '.services[strenv(KC_INSTANCE)].endpoints.https.url' "$KC_CONNECTIONS")
OIDC_ISSUER=$(yq -er '.services[strenv(KC_INSTANCE)].oidc.issuer' "$KC_CONNECTIONS")
OIDC_CLIENT_ID=$(yq -er '.oidc.requests[strenv(INSTANCE)].clientId' "$INSTALL_DIR/paperless-connections.yaml")
export OIDC_ISSUER OIDC_CLIENT_ID
yq -i '.resolved.oidc.bindings[strenv(INSTANCE)] = {
  "provider": strenv(KC_INSTANCE), "issuer": strenv(OIDC_ISSUER), "clientId": strenv(OIDC_CLIENT_ID)
}' "$VALUES"
```

The resolved provider binding must match `identityProvider`. Refresh it when provider choices change.

The next block supplies current administrator files at `$INSTALL_DIR/protected/keycloak-admin/{username,password}` from independent custody. Skip it if those files are already supplied. Use `$KC_DIR/credentials/bootstrap` only for an unchanged initial administrator; otherwise set `KC_ADMIN_INPUTS` to the authorized current credential. Do not query or reset runtime Secrets for an obsolete bootstrap password.

```bash
export KC_ADMIN_INPUTS="${KC_ADMIN_INPUTS:-$KC_DIR/credentials/bootstrap}"
mkdir -p "$INSTALL_DIR/protected/keycloak-admin"
(
  set -o noclobber
  cat "$KC_ADMIN_INPUTS/username" > "$INSTALL_DIR/protected/keycloak-admin/username"
  cat "$KC_ADMIN_INPUTS/password" > "$INSTALL_DIR/protected/keycloak-admin/password"
)
```

If this provider's HTTPS endpoint needs a supplied private/staging root, select its complete trusted PEM bundle for native curl in this shell before the commands below:

```bash
export CURL_CA_BUNDLE=/absolute/path/to/supplied/operator-ca-bundle.pem
```

Otherwise keep curl's default trust. This setting is for the workstation only; [Custom client CA trust](#custom-client-ca-trust) covers Paperless. Keep TLS verification enabled. Authenticate, list realms and render the proposed client.

```bash
ADMIN_DIR="$INSTALL_DIR/protected/keycloak-admin"
CLIENT_WORK=$(mktemp -d "$INSTALL_DIR/protected/keycloak-client.XXXXXX")
curl --fail-with-body --silent --show-error "$KC_URL/realms/master/protocol/openid-connect/token" \
  --data-urlencode client_id=admin-cli --data-urlencode grant_type=password \
  --data-urlencode "username@$ADMIN_DIR/username" --data-urlencode "password@$ADMIN_DIR/password" > "$CLIENT_WORK/token.json"
TOKEN=$(jq -er '.access_token' "$CLIENT_WORK/token.json")
REALM=${OIDC_ISSUER##*/}
REALM_PATH=$(jq -nr --arg realm "$REALM" '$realm | @uri')
ADMIN_URL="$KC_URL/admin/realms/$REALM_PATH"
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
  curl --config - --fail-with-body --silent --show-error "$KC_URL/admin/realms" | jq '.[].realm'
yq -o=json '.oidc.requests[strenv(INSTANCE)]' "$INSTALL_DIR/paperless-connections.yaml" |
  jq '{clientId, redirectUris, webOrigins, protocol: "openid-connect", enabled: true,
    publicClient: false, standardFlowEnabled: true, directAccessGrantsEnabled: false,
    implicitFlowEnabled: false, serviceAccountsEnabled: false,
    attributes: {"pkce.code.challenge.method": "S256"}}' > "$CLIENT_WORK/client.json"
cat "$CLIENT_WORK/client.json"
```

If the declared realm is absent and its creation authorized, create it once. Otherwise keep the existing enabled realm and its users unchanged:

```bash
jq -n --arg realm "$REALM" '{realm: $realm, enabled: true}' > "$CLIENT_WORK/realm.json"
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
  curl --config - --fail-with-body --silent --show-error --request POST "$KC_URL/admin/realms" \
    --header 'Content-Type: application/json' --data-binary "@$CLIENT_WORK/realm.json"
```

Inspect the exact client before creation:

```bash
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
  curl --config - --fail-with-body --silent --show-error --get "$ADMIN_URL/clients" \
    --data-urlencode "clientId=$OIDC_CLIENT_ID" > "$CLIENT_WORK/clients.json"
jq . "$CLIENT_WORK/clients.json"
```

For an absent authorized client only, create it once. An existing client must have the declared callbacks/origins, confidential standard flow and S256 PKCE, with implicit/direct grants/service accounts disabled. Reconcile differences deliberately; never reset an existing realm/client to make this recipe pass.

```bash
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
  curl --config - --fail-with-body --silent --show-error --request POST "$ADMIN_URL/clients" \
    --header 'Content-Type: application/json' --data-binary "@$CLIENT_WORK/client.json"
```

#### Retrieve the existing client secret

Retrieve the issued secret with GET, not POST (which rotates it). Before this block, store-backed operators select `INPUT_KEY=oidc-client-secret` at [Retain application inputs](#retain-application-inputs) and complete shared binding validation, but not generation or retrieval. The native value goes directly to encrypted custody without a plaintext response file:

```bash
set +x
unset INPUT_VALUE
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
  curl --config - --fail-with-body --silent --show-error --get "$ADMIN_URL/clients" \
    --data-urlencode "clientId=$OIDC_CLIENT_ID" > "$CLIENT_WORK/clients.json"
CLIENT_UUID=$(jq -er --arg id "$OIDC_CLIENT_ID" '[.[] | select(.clientId == $id)] |
  if length == 1 then .[0].id else error("Expected exactly one client") end' "$CLIENT_WORK/clients.json")
INPUT_VALUE=$(printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
  curl --config - --fail-with-body --silent --show-error "$ADMIN_URL/clients/$CLIENT_UUID/client-secret" |
  jq -erj '.value | select(type == "string" and length > 0)') || exit 1
unset TOKEN
```

With `pass`, now run [Retain a supplied secret](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#retain-a-supplied-secret) with this `INPUT_ID` and unexported `INPUT_VALUE`; it compares an existing entry and refuses mismatches without mutating the provider. Then retrieve `INPUT="$INPUT_ID"` through shared retrieval into the recorded working file. Without `pass`, compare or publish the supplied bytes directly:

```bash
(
  set -euo pipefail
  FILE="$INSTALL_DIR/protected/oidc-client-secret"
  test ! -L "$FILE"
  if [ -e "$FILE" ]; then
    test -f "$FILE"
    printf '%s' "$INPUT_VALUE" | cmp -s "$FILE" -
  else
    set -o noclobber
    printf '%s' "$INPUT_VALUE" > "$FILE"
  fi
)
unset INPUT_VALUE
```

Run only the applicable custody branch above. After successful retention/retrieval, remove the preparation-only response files:

```bash
rm -r "$CLIENT_WORK"
```

Configure intended users and any selected TOTP through native Keycloak administration. Check fresh login and deliberate account linking under [Verify useful behavior](#verify-useful-behavior) after Paperless is installed. Continue with the selected backup path or application inputs.

### External backup inputs

Choose a [direct endpoint](#select-an-external-repository) or an [existing Bartlized Restic deployment](#select-a-composed-restic-repository). Both paths need a dedicated, initialized HTTPS Restic repository. For fresh initialization, use a repository with no matching application history. To use existing history, follow [Recovery and replacement upgrade](#recovery-and-replacement-upgrade) with the retained Paperless key.

#### Select an external repository

Use the supplied endpoint:

```bash
export REPOSITORY_URL=rest:https://backup.example.org/paperless/
yq -i '.services[strenv(INSTANCE)].backup.repository = strenv(REPOSITORY_URL)' "$VALUES"
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
```

Continue directly to [Supply repository credentials](#supply-repository-credentials).

#### Select a composed Restic repository

Use an existing, admitted repository and leave `backup.repository` unset. Follow the Restic README matching the provider's recorded version; its [release records](https://github.com/bartlapp/bartl-restic/releases) identify artifacts and limits.

```bash
export RESTIC_DEPLOYMENT="${RESTIC_DEPLOYMENT:-restic}"
export REPOSITORY_NAME="${REPOSITORY_NAME:-paperless}"
RESTIC_INSTANCE=$(yq -er '.deployments[strenv(RESTIC_DEPLOYMENT)].instance' "$VALUES")
RESTIC_CLUSTER=$(yq -er '.deployments[strenv(RESTIC_DEPLOYMENT)].cluster' "$VALUES")
RESTIC_DIR="$WORK_DIR/clusters/$RESTIC_CLUSTER/applications/$RESTIC_INSTANCE"
if [ "$RESTIC_DEPLOYMENT" != "$RESTIC_INSTANCE" ]; then
  RESTIC_DIR="$RESTIC_DIR/deployments/$RESTIC_DEPLOYMENT"
fi
export RESTIC_INSTANCE
RESTIC_CONNECTIONS="$RESTIC_DIR/restic-connections.yaml"
printf 'cd %q\n' "$RESTIC_DIR"
```

Leave the Paperless shell open. In a separate direnv-hooked Bash terminal, run the printed `cd`, wait for the next prompt, then follow Restic's [Prepare chart-backed operations](https://github.com/bartlapp/bartl-restic/blob/main/README.md#prepare-chart-backed-operations) in the matching README. It refreshes `RESTIC_CONNECTIONS` without reinstalling Restic. Once it succeeds, return to the Paperless shell.

```bash
BACKUP_REPOSITORY=$(yq -er '.backup.providers[strenv(RESTIC_INSTANCE)].repositories[strenv(REPOSITORY_NAME)].repository' "$RESTIC_CONNECTIONS")
export BACKUP_REPOSITORY
yq -i '.services[strenv(INSTANCE)].backup.endpoint = strenv(RESTIC_INSTANCE) |
  .resolved.backup.bindings[strenv(INSTANCE)] = {
    "endpoint": strenv(RESTIC_INSTANCE), "repository": strenv(BACKUP_REPOSITORY)
  }' "$VALUES"
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
```

The declaration selects an existing repository; it does not prove that the repository is protected. Continue to the credential handoff.

#### Supply repository credentials

For Bartlized Restic, leave this Paperless terminal open. In the provider terminal, [resume the selected Restic deployment](https://github.com/bartlapp/bartl-restic/blob/main/README.md#resume-an-existing-deployment) if necessary and follow [Connect an application](https://github.com/bartlapp/bartl-restic/blob/main/README.md#connect-an-application) in the matching README. Set `CONSUMER_DEPLOYMENT` to this Paperless deployment and `REPOSITORY` to the selected repository. Return after the scoped handoff. For an external repository, supply equivalent retained credentials. Do not generate replacement credentials or run `restic init` here.

Supply `$INSTALL_DIR/repository/` with `password` (the independent repository encryption key), `username`, `restPassword` and optional `ca.crt`. The same repository-scoped append-only transport credential is used for capture and recovery. With native rest-server `--private-repos --append-only`, the username equals the repository name (`paperless` in the example); compatible external endpoints may supply a different scoped username. Destructive maintenance uses separate filesystem access held by the backup operator.

The `backupReader` and `backupWriter` bindings name operations, not different permissions. They share one Secret by default; explicit `backup.readerSecret` and `backup.writerSecret` bindings are supported. Create each distinct declared Secret from the same directory.

```bash
yq -r '.credentials.bindings[strenv(INSTANCE)] |
  [.backupReader.secretName, .backupWriter.secretName] | unique | .[]' \
  "$INSTALL_DIR/paperless-connections.yaml" |
while IFS= read -r name; do
  kubectl --context "$KUBE_CONTEXT" -n "$NS" create secret generic "$name" \
    --from-file="$INSTALL_DIR/repository/"
done
```

Without a repository selection, backup is not configured; `backup.enabled: false` explicitly disables it. The default empty schedule is manual-only. To schedule capture, set the agreed `services.<instance>.backup.schedule` before deployment (`timeZone` defaults to UTC). Preserve the matching `resolved.backup.bindings` entry with `backup.endpoint`. Do not combine endpoint and direct URLs; direct URLs require no resolved binding.

## Retain application inputs

Use this section with the installation's selected `pass` store. For first installation, retain `secret-key`, `database-password`, `bootstrap-password` and, when selected, `oidc-client-secret`. Set `INPUT_KEY` and run the selection block for each input not already retained. An OIDC handoff may send you here just for the provider secret; follow its return instructions and include that binding in the final required set.

```bash
set +x
set -euo pipefail
case "$INPUT_KEY" in
  secret-key|database-password|bootstrap-password|oidc-client-secret) SECRET_FORMAT=hex ;;
  *) exit 1 ;;
esac
export INPUT_OWNER_KIND=service INPUT_OWNER_ID="$INSTANCE"
export INPUT_PURPOSE="Paperless $INPUT_KEY"
export INPUT_FILE="$INSTALL_DIR/protected/$INPUT_KEY"
INPUT_ID=$(yq -o=json '.protectedInputs // {}' "$VALUES" |
  jq -r --arg instance "$INSTANCE" --arg purpose "$INPUT_PURPOSE" '
    [to_entries[] | select(.value.owner == {kind:"service",id:$instance} and
      .value.purpose == $purpose)] |
    if length > 1 then error("Ambiguous input binding") else .[0].key // "" end') || exit 1
if [ -z "$INPUT_ID" ]; then
  read -r -p 'Protected-input ID (lowercase, at most 63 characters): ' INPUT_ID
fi
[[ "$INPUT_ID" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] && [ "${#INPUT_ID}" -le 63 ] || exit 1
export INPUT_ID
INPUT_ENTRY=$(INPUT="$INPUT_ID" yq -r '.protectedInputs[strenv(INPUT)].credential.passEntry // ""' "$VALUES")
if [ -z "$INPUT_ENTRY" ]; then
  read -r -p 'Pass entry (without .gpg): ' INPUT_ENTRY
fi
export INPUT_ENTRY SECRET_FORMAT
```

Follow [Retain a protected input](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#retain-a-protected-input), skipping its interactive selection block. Validate the bindings. [Generate a genuinely new secret](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#generate-a-genuinely-new-secret) only for new application keys or passwords, using the selected hex format. Retrieve existing entries. For an issued OIDC secret, use [Retain a supplied secret](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#retain-a-supplied-secret); for an existing supplied file, use [Import an existing protected file](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#import-an-existing-protected-file).

After encrypted readback, assemble the first-install required set below. For each `INPUT` in that set, run the source/destination and retrieval blocks under [Retrieve protected inputs](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#retrieve-protected-inputs).

```bash
INPUT_KEYS=(secret-key database-password bootstrap-password)
if yq -e '.oidc.requests[strenv(INSTANCE)] != null' "$INSTALL_DIR/paperless-connections.yaml" >/dev/null; then
  INPUT_KEYS+=(oidc-client-secret)
fi
REQUIRED_INPUTS=()
for key in "${INPUT_KEYS[@]}"; do
  INPUT=$(yq -o=json '.protectedInputs // {}' "$VALUES" |
    jq -er --arg instance "$INSTANCE" --arg purpose "Paperless $key" '
      [to_entries[] | select(.value.owner == {kind:"service",id:$instance} and
        .value.purpose == $purpose)] |
      if length == 1 then .[0].key else error("Missing or ambiguous required input") end') || exit 1
  REQUIRED_INPUTS+=("$INPUT")
done
```

Keep matching working files; stop on a mismatch. Verify independent custody before creating Kubernetes Secrets.

## Prepare application credentials and configuration

This first block is only for a new instance without `pass`: generate the new values in empty working files and verify they are independently recoverable before creating Kubernetes Secrets. With `pass`, use the files from [Retain application inputs](#retain-application-inputs) instead. Existing and recovered deployments start at [Render configuration](#render-configuration) with their retained inputs, never with new keys.

```bash
(
  set -o noclobber
  for key in secret-key database-password bootstrap-password; do
    openssl rand -hex 32 | tr -d '\n' > "$INSTALL_DIR/protected/$key"
  done
)
```

For fresh initialization, select the nonsecret bootstrap username:

```bash
(
  set -o noclobber
  printf admin > "$INSTALL_DIR/protected/bootstrap-user"
)
```

### Custom client CA trust

If Paperless needs a private or staging issuer root, retain the complete PEM bundle below before rendering configuration. It **replaces** the Requests defaults for OIDC discovery, token exchange and userinfo; include public roots if needed. If omitted, native default trust applies. This does not change workstation trust, ingress TLS or Restic trust. Keep certificate and hostname verification enabled.

```bash
export CLIENT_CA_BUNDLE="${CLIENT_CA_BUNDLE:-/absolute/path/to/supplied/ca-bundle.pem}"
mkdir -p "$INSTALL_DIR/protected/client-ca"
cp "$CLIENT_CA_BUNDLE" "$INSTALL_DIR/protected/client-ca/ca-bundle.pem"
```

Rendering mounts the bundle from the separate `clientCA` Secret and sets `REQUESTS_CA_BUNDLE=/configuration/ca-bundle.pem`. An unusable path or bundle fails configuration or native HTTPS rather than bypassing verification. Retain it independently for recovery. For a running instance, use [Change client CA trust](#change-client-ca-trust).

### Render configuration

Use the selected chart, current declarations, retained Paperless key and database password, and any OIDC/client-CA inputs. For an existing deployment, first [prepare the chart-backed operation](#prepare-a-chart-backed-operation). Render and apply the configuration without printing protected values. For an existing or recovered deployment, stop this procedure at the end of the block; bootstrap is only for a new instance.

```bash
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=configuration \
  --show-only templates/configuration.yaml > "$INSTALL_DIR/configuration.yaml"
CONFIG_SECRET=$(yq -er '.configuration[strenv(INSTANCE)].secretName' "$INSTALL_DIR/configuration.yaml")
yq -o=json '.configuration[strenv(INSTANCE)]' "$INSTALL_DIR/configuration.yaml" > "$INSTALL_DIR/configuration.json"
jq --rawfile secretKey "$INSTALL_DIR/protected/secret-key" \
  --rawfile dbPassword "$INSTALL_DIR/protected/database-password" '
  .environment + {PAPERLESS_SECRET_KEY: ($secretKey | rtrimstr("\n")), PAPERLESS_DBPASS: ($dbPassword | rtrimstr("\n"))}
' "$INSTALL_DIR/configuration.json" > "$INSTALL_DIR/protected/environment.json"
if jq -e '.oidc.clientSecretRequired == true' "$INSTALL_DIR/configuration.json" >/dev/null; then
  jq --rawfile clientSecret "$INSTALL_DIR/protected/oidc-client-secret" '
    .PAPERLESS_SOCIALACCOUNT_PROVIDERS |=
      (fromjson | .openid_connect.APPS[0].secret = ($clientSecret | rtrimstr("\n")) | tojson)
  ' "$INSTALL_DIR/protected/environment.json" > "$INSTALL_DIR/protected/environment-oidc.json"
  mv "$INSTALL_DIR/protected/environment-oidc.json" "$INSTALL_DIR/protected/environment.json"
fi
if [ -e "$INSTALL_DIR/protected/client-ca/ca-bundle.pem" ] || [ -L "$INSTALL_DIR/protected/client-ca/ca-bundle.pem" ]; then
  test -s "$INSTALL_DIR/protected/client-ca/ca-bundle.pem"
  CLIENT_CA_SECRET=$(yq -er '.credentials.bindings[strenv(INSTANCE)].clientCA.secretName' "$INSTALL_DIR/paperless-connections.yaml")
  kubectl --context "$KUBE_CONTEXT" -n "$NS" create secret generic "$CLIENT_CA_SECRET" \
    --from-file=ca-bundle.pem="$INSTALL_DIR/protected/client-ca/ca-bundle.pem" --dry-run=client -o yaml | \
    kubectl --context "$KUBE_CONTEXT" apply --server-side --field-manager=paperless-preparation -f -
  jq '
    . + {REQUESTS_CA_BUNDLE: "/configuration/ca-bundle.pem"}
  ' "$INSTALL_DIR/protected/environment.json" > "$INSTALL_DIR/protected/environment-ca.json"
  mv "$INSTALL_DIR/protected/environment-ca.json" "$INSTALL_DIR/protected/environment.json"
fi
jq -n --arg name "$CONFIG_SECRET" --arg namespace "$NS" \
  --slurpfile environment "$INSTALL_DIR/protected/environment.json" '{
    apiVersion: "v1", kind: "Secret", type: "Opaque",
    metadata: {name: $name, namespace: $namespace}, stringData: $environment[0]
  }' | kubectl --context "$KUBE_CONTEXT" apply --server-side --field-manager=paperless-preparation -f -
```

### Create the bootstrap Secret

For fresh initialization with the default binding, create the bootstrap Secret. If `bootstrapSecret` was deliberately disabled, skip this block and [create the first administrator after installation](#create-an-administrator-without-bootstrap).

```bash
BOOTSTRAP_SECRET=$(yq -er '.credentials.bindings[strenv(INSTANCE)].bootstrap.secretName' "$INSTALL_DIR/paperless-connections.yaml")
kubectl --context "$KUBE_CONTEXT" -n "$NS" create secret generic "$BOOTSTRAP_SECRET" \
  --from-file=PAPERLESS_ADMIN_USER="$INSTALL_DIR/protected/bootstrap-user" \
  --from-file=PAPERLESS_ADMIN_PASSWORD="$INSTALL_DIR/protected/bootstrap-password"
```

Keep protected files mode 0600, outside Git and independently recoverable. Keep the logical application's Paperless key, OIDC client secret and repository inputs through replacement. The database password, bootstrap inputs and supplied TLS files belong to the selected deployment; recover the original inputs where required. `protected/environment.json` is regenerated, and Keycloak administrator files are preparation-only. Reconstruction restores Paperless accounts, not the identity provider. Do not add controller-owned settings or custom init/consume scripts to the configuration Secret.

## Install and verify

Create the application resource once with explicit target runtime intent, before installing its controller. Use this same creation block for a prepared replacement, then return to its recovery procedure rather than testing ordinary ingress here. A compatible `v1alpha2` CRD may be reused. Before sharing a cluster, compare its existing CRD schema against the selected archive and every installed controller. A `v1alpha1` source requires a **new target cluster**, not CRD replacement or conversion. The namespace/slot must be empty.

```bash
kubectl --context "$KUBE_CONTEXT" get crd paperlessapplications.paperless.bartl.sh \
  --ignore-not-found -o json > "$INSTALL_DIR/existing-crd.json"
if [ -s "$INSTALL_DIR/existing-crd.json" ]; then
  jq -e '.spec.versions | length == 1 and .[0].name == "v1alpha2" and .[0].served and .[0].storage' \
    "$INSTALL_DIR/existing-crd.json"
else
  kubectl --context "$KUBE_CONTEXT" create -f "$CHART/crds/paperlessapplications.yaml"
fi
kubectl --context "$KUBE_CONTEXT" wait crd/paperlessapplications.paperless.bartl.sh \
  --for=condition=Established --timeout=60s
export INITIAL_RUNNING=true INITIAL_REPLICAS=1
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --show-only templates/application.yaml |
  yq '.spec.running = env(INITIAL_RUNNING) | .spec.replicas = env(INITIAL_REPLICAS) |
    .metadata.labels."app.kubernetes.io/managed-by" = "Helm" |
    .metadata.annotations."meta.helm.sh/release-name" = strenv(RELEASE) |
    .metadata.annotations."meta.helm.sh/release-namespace" = strenv(NS)' |
  kubectl --context "$KUBE_CONTEXT" -n "$NS" create -f -
unset INITIAL_RUNNING INITIAL_REPLICAS
```

The block selects `running: true` and one replica. Change these only to express the intended new deployment state; later Helm updates must preserve it. The Ready wait below is for one running replica. For other intent, run the Helm install, then use [Verify runtime state](#verify-runtime-state) for `Stopped` or `ApplicationStopped` as applicable.

```bash
helm install "$RELEASE" "$CHART" --server-side=false --kube-context "$KUBE_CONTEXT" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --wait=legacy --timeout=5m
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless --for=condition=Ready --timeout=30m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json | \
  jq -e '.metadata.generation as $g | .status.observedGeneration == $g and
    any(.status.conditions[]; .type == "Ready" and .status == "True" and .observedGeneration == $g)'
curl --fail --silent --show-error --output /dev/null "$PAPERLESS_URL"
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o yaml
```

Helm waits for controller infrastructure. Require current-generation Ready and confirm `status.version` matches the selected native release. Startup uses existing owned state without backup access. Only absent state triggers backup lookup: restore the latest complete matching point and migrate if needed, or initialize if there is no point. Lookup, integrity and identity errors do not authorize initialization.

### Create an administrator without bootstrap

Only for a freshly initialized library where `bootstrapSecret` was deliberately disabled and no administrator exists, run Paperless's native interactive command after Ready:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec -it deployment/paperless -c paperless -- \
  uv run --no-project python manage.py createsuperuser
```

Retain the selected administrator credentials through the installation's protected channel. This is not a recovery/reset step; restored accounts already exist.

### Verify useful behavior

Starting condition: `PAPERLESS_URL` names the real HTTPS endpoint and an existing administrator login is available through the installation's protected channel. [Verify runtime state](#verify-runtime-state) derives the endpoint from `.spec.ingress.host` without rendering declarations or fetching runtime Secrets.

Use the existing administrator account to check **System Status**. Require database, Redis and Celery `OK` before testing documents. The authenticated `GET /api/status/` reports `database.status`, `tasks.redis_status` and `tasks.celery_status`. Ready and a successful rollout do not prove these dependencies work. If native health does not settle, retain and diagnose the errors rather than restarting companions or repeating writes.

Through real HTTPS, verify the agreed login, document intake and processing, search and original download. Check the grants and workflows this installation uses. Verify fresh provider MFA if selected; see [native reader permissions](#oidc-mfa-and-token-recovery). The synthetic-library matrix is for [package qualification](#maintainer-procedures-and-evidence), not for routine installation or restart.

## Resume an existing deployment

### Load retained context

In direnv-hooked Bash, enter the actual retained deployment directory; replacements use their nested `deployments/<deployment>` directory.

```bash
cd /actual/path/to/customer-installation/clusters/cluster-1/applications/paperless
```

At the next prompt, the direnv deployment context file (`.envrc`) has loaded this deployment's recorded cluster access, namespace, release and installation paths:

```bash
set -euo pipefail
umask 077
```

Load this context before operating an existing deployment. Status, stop/start, native restart, capture and publication retry do not need a chart, rendered declarations or newly supplied workstation credentials.

### Inspect an installed deployment

For status inspection of an application expected to exist:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o yaml
```

### Reacquire the recorded chart

Starting condition: retained context loaded and the selected operation needs the chart. This block creates no cluster resources or credentials:

```bash
if [ ! -d "$CHART" ]; then
  mkdir -p "$WORK_DIR/packages/$PACKAGE"
  CHART_STAGE=$(mktemp -d "$WORK_DIR/packages/.paperless.XXXXXX")
  helm pull "$CHART_REF" --version "$PACKAGE_VERSION" --untar --untardir "$CHART_STAGE"
  mv "$CHART_STAGE/bartl-paperless" "$CHART"
  rm -r "$CHART_STAGE"
fi
```

### Prepare a chart-backed operation

With retained context loaded, [reacquire the recorded chart](#reacquire-the-recorded-chart) if missing. Render declarations only if the task uses them; a Helm-only operation just needs the chart. The block below does not change cluster resources.

```bash
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
```

If configuration work needs missing protected files, [validate and retrieve the required inputs](#validate-and-retrieve-required-inputs) without retargeting the deployment. Without `pass`, supply the retained files in its `protected/` directory. Do not fetch runtime Secrets, generate identity or reset bootstrap credentials.

## Capture, publication and retry

Load [retained context](#load-retained-context). A new capture needs a running application, configured backup and sufficient staging. Publication retry instead needs a complete retained capture and working repository access; leave runtime intent unchanged. For a final point that leaves the source stopped, use [Final capture and source stop](#final-capture-and-source-stop).

Manual and scheduled capture pause intake, login, search and downloads while native writers settle and the database and files are captured. If run intent permits resumption, ordinary capture resumes before upload and verification. `backup.drainSeconds` (default 300) bounds draining, not the outage; native checks, capture and resumption also take time, so there is no fixed outage bound.

### Submit an ordinary capture

```bash
REQUEST="manual-$(openssl rand -hex 8)"
kubectl --context "$KUBE_CONTEXT" -n "$NS" annotate paperlessapplication/paperless \
  "paperless.bartl.sh/backup-request=$REQUEST" --overwrite
```

Follow [Observe a backup request](#observe-a-backup-request).

### Observe a backup request

Starting condition: `REQUEST` is the unique identity submitted by an ordinary or final capture. Run this block in Bash 5. It records the matching terminal observation in `backup-status.json` and replaces `backup-result.json` only if that request is Published with a valid snapshot ID.

```bash
(
  set -euo pipefail
  : "${REQUEST:?Set REQUEST to the submitted backup request}"
  stage="$INSTALL_DIR/.backup-observe"
  if ! mkdir "$stage"; then
    printf 'Cannot acquire the observation lock at %s. If left by an interrupted shell, verify no observer is active before removing it.\n' "$stage" >&2
    exit 1
  fi
  watch_pid=
  cleanup() {
    if [[ -n "$watch_pid" ]]; then
      kill "$watch_pid" 2>/dev/null || :
      wait "$watch_pid" 2>/dev/null || :
    fi
    rm -f "$stage/terminal.json" "$stage/result.json"
    rmdir "$stage"
  }
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP

  if ! kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
    --for="jsonpath={.status.backup.request}=$REQUEST" --timeout=10m; then
    printf 'Request %s was not observed; inspect the application and annotation before retrying.\n' "$REQUEST" >&2
    exit 1
  fi

  exec {watch_fd}< <(exec kubectl --context "$KUBE_CONTEXT" --request-timeout=6h -n "$NS" \
    get paperlessapplication/paperless --watch --output-watch-events -o json)
  watch_pid=$!
  observation_status=0
  jq -en --arg request "$REQUEST" '
    first(inputs |
      if .type == "ERROR" then error(.object.message // "Kubernetes watch error") else . end |
      .object |
      select(.status.backup.request == $request and
        (.status.backup.phase == "Published" or .status.backup.phase == "Failed")))
    // error("No terminal observation for request \($request)")' \
    <&"$watch_fd" >"$stage/terminal.json" || observation_status=$?

  # Stop and reap the watch ourselves; a quiet server need not send another event.
  # Keep the read descriptor open until then so closing jq cannot cause SIGPIPE.
  signal_status=0
  kill "$watch_pid" 2>/dev/null || signal_status=$?
  watch_status=0
  wait "$watch_pid" || watch_status=$?
  watch_pid=
  exec {watch_fd}<&-
  if (( observation_status != 0 || (watch_status != 0 && (watch_status != 143 || signal_status != 0)) )); then
    printf 'Request %s did not produce a usable terminal observation; inspect the application and actual Jobs/Pods before retrying.\n' "$REQUEST" >&2
    exit 1
  fi

  mv -f "$stage/terminal.json" "$INSTALL_DIR/backup-status.json"
  phase=$(jq -er '.status.backup.phase' "$INSTALL_DIR/backup-status.json")
  if [[ "$phase" == Failed ]]; then
    jq -r '.status.backup.error // "Backup request failed"' "$INSTALL_DIR/backup-status.json" >&2
    exit 1
  fi
  if ! jq -e --arg request "$REQUEST" '.status.backup |
    .request == $request and .phase == "Published" and
    (.snapshotID | strings | test("\\A[a-f0-9]{64}\\z"))' "$INSTALL_DIR/backup-status.json" >/dev/null; then
    printf 'Request %s reports Published with an invalid snapshot ID; inspect backup-status.json.\n' "$REQUEST" >&2
    exit 1
  fi
  cp "$INSTALL_DIR/backup-status.json" "$stage/result.json"
  mv -f "$stage/result.json" "$INSTALL_DIR/backup-result.json"
)
```

Require `Published` for this request. Inspect `captureOperation`, `capturedAt`, `resumed`, `repositoryID`, the full `snapshotID` and `publishedAt`. Keep the request-matched `backup-result.json`; do not replace it with a later `get`. Publication restores and byte-checks the candidate before marking the point complete. `BackupFailed` is separate from application Ready.

### Retry a failed capture or publication

For a complete verified capture, including one whose later resumption failed, correct the relevant [repository inputs](#external-backup-inputs) or [application configuration](#prepare-application-credentials-and-configuration), inspect staging with `kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc,pods`, then [submit](#submit-an-ordinary-capture) and [observe](#observe-a-backup-request) a new request. It retries publication of that capture, not of newer work. After success, request another capture to include later work. Do not start a stopped instance to retry publication.

An incomplete or uncertain capture cannot be published. If a read-only snapshot failed after quiescence but native checks confirm the source is intact, ordinary start and stop remain available and a new request can retry capture. Unresolved work, uncertain integrity and incomplete native transitions stay isolated. Do not purge queues or clear markers. Native Jobs have six-hour outer deadlines; detached capture has a one-hour bound. If the six-hour observation expires, inspect the same request and actual resources before deciding what to do.

Monitor staging, overdue/failed requests, capture age and required independent replication. Do not prune an active/retry capture or the last usable point. Old capture cleanup needs verified publication/protection and the customer's retention authorization.

## Source retention

Keep an intake original until processing has completed, the stored original is readable, and a published, verified point containing it is protected against the declared failure. If protection requires a secondary, check the backup service's result; primary publication alone does not suffice. The original paper, email or device can serve as the retained source if it survives that failure. Otherwise keep a durable holding copy.

Use the capture boundary and exact Restic point in the result. A point published after ingestion may have begun before it; check the inventory and original checksums when inclusion is uncertain. Only dispose of authorized copies. A backup does not authorize destroying legally required originals.

After recovery, compare retained sources with the restored library before re-ingesting missing documents. Matching bytes alone do not authorize a replay or merge.

## Verify runtime state

Load [retained context](#load-retained-context) for the existing application. This read-only check uses its actual run intent and current generation. A running one-replica instance needs the real HTTPS route from `.spec.ingress.host`.

```bash
wait_or_inspect() {
  if ! "$@"; then
    kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication,pods,jobs,deployments,replicasets
    printf 'Runtime state is unconfirmed; inspect actual resources before further action.\n' >&2
    exit 1
  fi
}
wait_until() {
  local deadline="$1"
  shift
  local remaining=$((deadline - SECONDS))
  if (( remaining <= 0 )); then
    wait_or_inspect false  # force the common inspection path
  fi
  wait_or_inspect "$@" --timeout="${remaining}s"
}

RUNNING=$(kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o jsonpath='{.spec.running}')
REPLICAS=$(kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o jsonpath='{.spec.replicas}')
GENERATION=$(kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o jsonpath='{.metadata.generation}')
case "$RUNNING:$REPLICAS" in
  false:*)
    STOP_DEADLINE=$((SECONDS + 7 * 60 * 60))
    wait_until "$STOP_DEADLINE" kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
      --for=jsonpath='{.status.observedGeneration}'="$GENERATION"
    wait_until "$STOP_DEADLINE" kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
      --for=condition=Stopped
    kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json | jq -e '.metadata.generation as $g |
      .status.observedGeneration == $g and .status.state == "Stopped" and
      any(.status.conditions[]; .type == "Stopped" and .status == "True" and .observedGeneration == $g)'
    kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication,pods,jobs,deployments,replicasets
    ;;
  true:0)
    RUNTIME_DEADLINE=$((SECONDS + 30 * 60))
    wait_until "$RUNTIME_DEADLINE" kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
      --for=jsonpath='{.status.observedGeneration}'="$GENERATION"
    wait_until "$RUNTIME_DEADLINE" kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
      --for=jsonpath='{.status.state}'=ApplicationStopped
    kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json | jq -e '.metadata.generation as $g |
      .status.observedGeneration == $g and
      .status.state == "ApplicationStopped" and .status.replicas == 0'
    kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout status deployment/paperless-db --timeout=10m
    kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout status deployment/paperless-redis --timeout=10m
    ;;
  true:1)
    RUNTIME_DEADLINE=$((SECONDS + 30 * 60))
    wait_until "$RUNTIME_DEADLINE" kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
      --for=jsonpath='{.status.observedGeneration}'="$GENERATION"
    wait_until "$RUNTIME_DEADLINE" kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
      --for=condition=Ready
    kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json | jq -e '.metadata.generation as $g |
      .status.observedGeneration == $g and
      any(.status.conditions[]; .type == "Ready" and .status == "True" and .observedGeneration == $g)'
    PAPERLESS_HOST=$(kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o jsonpath='{.spec.ingress.host}')
    PAPERLESS_URL="https://$PAPERLESS_HOST"
    curl --fail --silent --show-error --output /dev/null "$PAPERLESS_URL"
    ;;
  *)
    printf 'Unsupported runtime intent running=%s replicas=%s\n' "$RUNNING" "$REPLICAS" >&2
    exit 1
    ;;
esac
```

For `false:*`, require no application, database, Redis or native-Job Pods, including terminating Pods. For `true:0`, require available dedicated PostgreSQL and Redis. For `true:1`, complete [native System Status and useful document acceptance](#verify-useful-behavior) through the derived endpoint. Shared/external OIDC and backup services are outside these checks. Any wait expiry leaves state unconfirmed; inspect the application and actual Pods/Jobs before further action.

## Apply changes to a running deployment

Starting condition: capture/publication is settled and no state-changing native work is executing. Edit the intended retained configuration, then [reacquire the recorded chart](#reacquire-the-recorded-chart). Apply static scheduling changes without changing run or routing intent:

```bash
helm upgrade "$RELEASE" "$CHART" --server-side=false --kube-context "$KUBE_CONTEXT" -n "$NS" --reset-values -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --wait=legacy --timeout=5m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o yaml
```

Confirm the edited field, then [verify runtime state](#verify-runtime-state). Helm patches static differences from the previous release manifest; it preserves runtime fields absent from both manifests and does not repair unchanged out-of-band edits. Restore supported direct edits before conflicting changes. Use [replacement](#recovery-and-replacement-upgrade) to change versions or recover failed state, not an in-place configuration change.

## Stop, start and restart

Load [retained context](#load-retained-context) only. None of these operations downloads a chart, renders connections or edits installation values.

### Stop

Stop closes access and stops dedicated PostgreSQL and Redis after any explicitly requested or already admitted capture/publication, without resuming writers. The controller, data, credentials and replica intent remain. A failed backup stays visible and is not a recovery point. Stop never starts an already stopped application to capture a backup.

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" patch paperlessapplication/paperless \
  --type=merge -p '{"spec":{"running":false}}'
```

Follow [Verify runtime state](#verify-runtime-state) through termination. Stop leaves external OIDC and backup services alone. An interrupted native mutation remains failed across restarts; preserve diagnostics and [reconstruct on an independent target](#recovery-and-replacement-upgrade). If native work already completed with a verifiable result, stop retains it and does not advance the transition; an explicit start can validate and use it.

### Start

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" patch paperlessapplication/paperless \
  --type=merge -p '{"spec":{"running":true}}'
```

Follow [Verify runtime state](#verify-runtime-state). Start preserves the selected replica count.

### Scale the application component

Select zero or one application replica. Zero stops the application, including its consumer, scheduler and worker, but leaves the database and broker up while `spec.running` is true. Capture requires the application to be running so it can settle work.

```bash
export REPLICAS=0  # select exactly one: 0 or 1
case "$REPLICAS" in
  0|1) ;;
  *)
    printf 'Unsupported replica count %s; expected 0 or 1\n' "$REPLICAS" >&2
    exit 1
    ;;
esac
kubectl --context "$KUBE_CONTEXT" -n "$NS" scale paperlessapplication/paperless --replicas="$REPLICAS"
```

Follow [Verify runtime state](#verify-runtime-state). Scaling does not change `spec.running`; a whole-application stop wins over any replica count. `ApplicationStopped` is distinct from whole-application `Stopped`.

### Restart an independent component

Select the component requiring restart; do not restart its companions:

```bash
export COMPONENT=paperless  # paperless, paperless-db or paperless-redis
kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout restart "deployment/$COMPONENT"
kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout status "deployment/$COMPONENT" --timeout=10m
```

Follow [Verify runtime state](#verify-runtime-state) for the actual runtime intent. A restart does not change runtime intent or bypass failed-state isolation. Do not interrupt an admitted capture or native transition as routine maintenance.

Loss of observation does not revoke established execution. Ready, applied configuration and stop remain unconfirmed until inspected; do not proceed with management work that depends on them. Invalid backup scheduling and failed publication do not themselves mean the application failed.

## OIDC, MFA and token recovery

Configure [OIDC and client inputs](#optional-identity-and-backup), then [render configuration](#render-configuration) rather than hand-writing allauth JSON. Use a fresh browser session to verify login and any provider TOTP selected for the intended users. Paperless manages its own users, groups and object permissions. Link existing accounts through their native profiles, not by assuming matching email proves identity. Provision users and permissions through native administration, not during startup.

A read-only browser group needs `view_document`, `view_uisettings`, `add_uisettings`, `change_uisettings` and `view_savedview`, in addition to its document object grants. Native metadata views may also need `view_tag`, `view_correspondent`, `view_documenttype` and `view_storagepath`. UI-settings permissions do not grant document modification or user administration.

Recovering the database retains the selected point's API tokens and sessions; see [Records after restore](#records-after-restore) for later revocations and changes. Token reacquisition is not required for startup. When a local password account needs its existing token delivered again, use `POST /api/token/` (with the native `code` if Paperless-local MFA is enabled). For an SSO-only user, an authorized operator can use:

```sh
# Treat stdout as a secret; do not put it in general logs.
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec deployment/paperless -c paperless -- \
  uv run --no-project python manage.py drf_create_token USERNAME
```

Omit `--reset`/`-r` to return an existing token without rotation. This neither sets a local password nor elevates permissions. Deliver the value through the protected credential channel. An authenticated user can also read their own token with `GET /api/profile/`; `generate_auth_token` rotates it instead. Interactive MFA does not protect subsequent bearer-token use.

### Change client CA trust

Starting condition: a running deployment with no executing capture or failed transition. Load retained context and [prepare the chart-backed operation](#prepare-a-chart-backed-operation). Replace the retained `protected/client-ca/ca-bundle.pem` with the intended complete root bundle, or remove that selected file to return to native default trust. Repeat [configuration rendering](#render-configuration), then restart the application so native clients reload configuration:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout restart deployment/paperless
kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout status deployment/paperless --timeout=10m
```

Verify a fresh OIDC browser login if selected; startup alone does not prove discovery, token exchange and userinfo work. This changes neither ingress TLS nor Restic trust.

### Authenticate for a Keycloak secret read

This read-only handoff is for [rotation](#rotate-the-oidc-client-secret). In the retained Paperless shell, select its recorded Keycloak deployment. Supply the current authorized administrator files and validating curl trust from [Compose with an existing Keycloak](#compose-with-an-existing-keycloak). Refresh an outdated declaration using Keycloak's [recorded-chart preparation](https://github.com/bartlapp/bartl-keycloak/blob/main/README.md#prepare-the-recorded-chart-for-helm-operations), not reinstallation.

```bash
set +x
set -euo pipefail
read -r -p 'Recorded Keycloak deployment: ' KC_DEPLOYMENT
export KC_DEPLOYMENT
KC_INSTANCE=$(yq -er '.deployments[strenv(KC_DEPLOYMENT)].instance' "$VALUES")
KC_CLUSTER=$(yq -er '.deployments[strenv(KC_DEPLOYMENT)].cluster' "$VALUES")
KC_DIR="$WORK_DIR/clusters/$KC_CLUSTER/applications/$KC_INSTANCE"
if [ "$KC_DEPLOYMENT" != "$KC_INSTANCE" ]; then
  KC_DIR="$KC_DIR/deployments/$KC_DEPLOYMENT"
fi
export KC_INSTANCE
yq -e '.services[strenv(INSTANCE)].identityProvider == strenv(KC_INSTANCE) and
  .resolved.oidc.bindings[strenv(INSTANCE)].provider == strenv(KC_INSTANCE)' "$VALUES" >/dev/null
KC_CONNECTIONS="$KC_DIR/connections.yaml"
KC_URL=$(yq -er '.services[strenv(KC_INSTANCE)].endpoints.https.url' "$KC_CONNECTIONS")
OIDC_ISSUER=$(yq -er '.resolved.oidc.bindings[strenv(INSTANCE)].issuer' "$VALUES")
OIDC_CLIENT_ID=$(yq -er '.resolved.oidc.bindings[strenv(INSTANCE)].clientId' "$VALUES")
ADMIN_DIR="$INSTALL_DIR/protected/keycloak-admin"
CLIENT_WORK=$(mktemp -d "$INSTALL_DIR/protected/keycloak-client.XXXXXX")
unset TOKEN
TOKEN=$(curl --fail-with-body --silent --show-error "$KC_URL/realms/master/protocol/openid-connect/token" \
  --data-urlencode client_id=admin-cli --data-urlencode grant_type=password \
  --data-urlencode "username@$ADMIN_DIR/username" --data-urlencode "password@$ADMIN_DIR/password" |
  jq -er '.access_token | select(type == "string" and length > 0)') || exit 1
REALM=${OIDC_ISSUER##*/}
REALM_PATH=$(jq -nr --arg realm "$REALM" '$realm | @uri')
ADMIN_URL="$KC_URL/admin/realms/$REALM_PATH"
```

Run only the GET extraction block at [Retrieve the existing client secret](#retrieve-the-existing-client-secret). It returns the actual secret in unexported `INPUT_VALUE` and unsets `TOKEN`. Return to rotation for encrypted retention, replacement of the disposable working file and cleanup; do not run the realm/client creation blocks.

### Rotate the OIDC client secret

Keep the same provider, issuer and client ID. Coordinate the authorized native provider rotation and login interruption. No capture or native transition may be executing. With [retained context](#load-retained-context) and `pass`, set `INPUT_KEY=oidc-client-secret` and run only the selection block under [Retain application inputs](#retain-application-inputs). Select a new encrypted entry and keep the former entry for coordinated rollback.

```bash
PREVIOUS_ENTRY="$INPUT_ENTRY"
read -r -p 'New OIDC secret pass entry (without .gpg): ' INPUT_ENTRY
test -n "$INPUT_ENTRY" && test "$INPUT_ENTRY" != "$PREVIOUS_ENTRY" || exit 1
case "$INPUT_ENTRY" in /*|*/|*.gpg|-*|~*) exit 1 ;; esac
case "/$INPUT_ENTRY/" in */../*|*/./*|*//*) exit 1 ;; esac
test ! -e "$PASSWORD_STORE_DIR/$INPUT_ENTRY.gpg" && test ! -L "$PASSWORD_STORE_DIR/$INPUT_ENTRY.gpg" || exit 1
export INPUT_ENTRY
yq -i '.protectedInputs[strenv(INPUT_ID)].credential.passEntry = strenv(INPUT_ENTRY)' "$VALUES"
```

Validate the new binding. With `pass`, obtain the actual new value as unexported `INPUT_VALUE` through [Authenticate for a Keycloak secret read](#authenticate-for-a-keycloak-secret-read) or your provider's native secret read (unset `INPUT_VALUE` first). [Retain the supplied secret](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#retain-a-supplied-secret). Only after encrypted readback, remove the disposable old OIDC file and retrieve `INPUT="$INPUT_ID"` to the recorded path. Remove `CLIENT_WORK` if the Keycloak handoff created it. Without `pass`, supply and independently retain the new provider value at the same working path.

[Prepare the chart-backed operation](#prepare-a-chart-backed-operation), then run [Render configuration](#render-configuration). Apply it without starting an intentionally stopped instance:

```bash
APPLICATION=$(kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json)
RUNNING=$(jq -er '.spec.running | tostring' <<< "$APPLICATION")
REPLICAS=$(jq -er '.spec.replicas // 1' <<< "$APPLICATION")
if [ "$RUNNING" = true ] && [ "$REPLICAS" -gt 0 ]; then
  kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout restart deployment/paperless
  kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout status deployment/paperless --timeout=10m
  kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless --for=condition=Ready --timeout=20m
fi
```

For a running application with positive replicas, check a fresh provider login and existing account permissions through [Verify useful behavior](#verify-useful-behavior). A stopped or zero-replica application uses the new value when it is explicitly started or scaled up; rotation does not change either intent.

## Recovery and replacement upgrade

Use this sequence for same-release recovery or the supported 3.3.0 → 3.3.1 upgrade. Source and target share `VALUES` and logical instance, not storage or run intent. Supply a compatible independent placement, four empty claims, retained Paperless key and selected client inputs, a usable repository and an authorized recovery point.

The documented cutover uses an administrator-only Traefik review route while ordinary ingress is off. Choose a reviewer IPv4/CIDR distinguishable from ordinary clients; a shared NAT or proxy address is unsuitable. Block direct-service and alternate-route bypass and isolate production outbound effects. An equivalent supplied cluster must provide the same verified isolation.

Follow the contract's [responsibility boundaries](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#responsibility-boundaries) and [service activation](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#service-authority-and-promotion). Isolated reconstruction does not require the application to contact or retire the source. In the cutover below, the operator withdraws the source before target installation and review, confirms exclusion independently before production activation and handles any returning source. Target Ready proves neither exclusion nor activation.

For a new target, resolve latest stable once, before interrupting a reachable source. Check the release's supported source-data versions and keep that target artifact through the operation. For a lost source, use independently retained context without calling its API.

```bash
export TARGET_PACKAGE=paperless-replacement
mkdir -p "$WORK_DIR/packages"
TARGET_STAGE=$(mktemp -d "$WORK_DIR/packages/.paperless.XXXXXX")
helm pull oci://ghcr.io/bartlapp/bartl-paperless --untar --untardir "$TARGET_STAGE"
export TARGET_PACKAGE_VERSION
TARGET_PACKAGE_VERSION=$(helm show chart "$TARGET_STAGE/bartl-paperless" | yq -er '.version')
printf 'Target procedure: https://github.com/bartlapp/bartl-paperless/blob/v%s/README.md\nTarget release: https://github.com/bartlapp/bartl-paperless/releases/tag/v%s\n' "$TARGET_PACKAGE_VERSION" "$TARGET_PACKAGE_VERSION"
yq -e '.spec.versions[] | select(.name == "v1alpha2" and .served == true) |
  .schema.openAPIV3Schema.properties.spec.properties.running.type == "boolean"' \
  "$TARGET_STAGE/bartl-paperless/crds/paperlessapplications.yaml" >/dev/null || {
  printf '%s\n' 'Stop: target stable does not provide the required lifecycle interface. Use its matching procedure; do not interrupt the source.' >&2
  exit 1
}
jq -e '.definitions.service.properties | type == "object" and (has("tls") | not)' \
  "$TARGET_STAGE/bartl-paperless/interface.schema.json" >/dev/null || {
  printf '%s\n' 'Stop: selected target chart does not provide the required Secret-only TLS interface. Use its matching prior procedure; do not interrupt the source.' >&2
  exit 1
}
MATCHING_PACKAGE=$(yq -o=json '.packages // {}' "$VALUES" |
  jq -r --arg version "$TARGET_PACKAGE_VERSION" '[to_entries[] |
    select(.value.chart == "oci://ghcr.io/bartlapp/bartl-paperless" and .value.version == $version) | .key][0] // empty')
if [ -n "$MATCHING_PACKAGE" ]; then TARGET_PACKAGE="$MATCHING_PACKAGE"; fi
```

### Final capture and source stop

For a lost source, skip the live actions and go to [Select the recovery point](#select-the-recovery-point). Otherwise keep the source installed through target acceptance. Load the source context and [prepare the chart-backed operation](#prepare-a-chart-backed-operation). Withdraw all intake paths and prevent concurrent publication or configuration changes. Leave writers running for final capture, but disable public ingress and the schedule first.

```bash
export SOURCE_DEPLOYMENT="$DEPLOYMENT"
export SOURCE_DIR="$INSTALL_DIR"
if [ ! -e "$SOURCE_DIR/backup-schedule-before-operation" ]; then
  (set -o noclobber; yq -r '.services[strenv(INSTANCE)].backup.schedule // ""' "$VALUES" \
    > "$SOURCE_DIR/backup-schedule-before-operation")
fi
BACKUP_SCHEDULE=$(cat "$SOURCE_DIR/backup-schedule-before-operation")
export BACKUP_SCHEDULE
yq -i '.operations.deployments[strenv(DEPLOYMENT)].ingressEnabled = false |
  .services[strenv(INSTANCE)].backup.schedule = ""' "$VALUES"
helm upgrade "$RELEASE" "$CHART" --server-side=false --kube-context "$KUBE_CONTEXT" -n "$NS" --reset-values -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --wait=legacy --timeout=5m
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless --for=condition=Ready --timeout=30m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json | \
  jq -e '.metadata.generation as $g | .status.observedGeneration == $g and
    any(.status.conditions[]; .type == "Ready" and .status == "True" and .observedGeneration == $g)'
```

While the source is still running, [settle any previous capture or publication](#capture-publication-and-retry), including an older retained point awaiting retry. Then submit final capture and ordinary stop in **one API update**. Capture uses the already-running application and does not resume writers after the point is taken; publication completes before ordinary stop. Separate calls could let writers resume before stop is requested.

If acknowledgement is lost, inspect the live request, capture boundary and phase before acting. Observe that same request; a timeout alone does not justify starting the source or submitting another capture.

```bash
REQUEST="final-$(openssl rand -hex 8)"
kubectl --context "$KUBE_CONTEXT" -n "$NS" patch paperlessapplication/paperless --type=merge \
  -p "$(jq -nc --arg request "$REQUEST" \
    '{metadata:{annotations:{"paperless.bartl.sh/backup-request":$request}},spec:{running:false}}')"
```

Follow [Observe a backup request](#observe-a-backup-request) with this `REQUEST`, then require the final-point boundary:

```bash
jq -e --arg request "$REQUEST" '.status.backup |
  .request == $request and .resumed != true and
  (.captureOperation | length > 0)' "$INSTALL_DIR/backup-result.json"
```

Require the completed point and any required secondary protection. If publication fails, the complete capture is retained and stop intent stays in force; [retry publication](#retry-a-failed-capture-or-publication) without starting writers. A failed or uncertain capture is not a recovery point. A completed backup does not impose a separate startup lock.

Wait for ordinary stop with the controller and application resource still present.

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless --for=condition=Stopped --timeout=30m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json | \
  jq -e '.metadata.generation as $g | .status.observedGeneration == $g and
    any(.status.conditions[]; .type == "Stopped" and .status == "True" and .observedGeneration == $g)'
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pods,jobs,deployments,replicasets
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc -o json > "$SOURCE_DIR/source-pvc.json"
```

Require no source application, database, broker or native-Job Pods, including terminating Pods. Ordinary stopped intent survives controller/component restart. Direct and stale-address requests must fail before target activation. For an unavailable source, enforce withdrawal independently before activation; DNS or unreachability is insufficient.

#### Select the recovery point

For a lost source, select `SOURCE_DEPLOYMENT` and the independently recovered `SOURCE_DIR` without contacting it. Retain the original `backup.schedule` in `"$SOURCE_DIR/backup-schedule-before-operation"`; do not overwrite an existing interrupted operation's saved value with the temporarily empty schedule.

Select the authorized full snapshot ID from the final capture receipt or the retained recovery selection:

```bash
set -euo pipefail
SOURCE_INSTANCE=$(SOURCE_DEPLOYMENT="$SOURCE_DEPLOYMENT" yq -er '.deployments[strenv(SOURCE_DEPLOYMENT)].instance' "$VALUES")
if [ -f "$SOURCE_DIR/backup-result.json" ]; then
  jq -e --arg instance "$SOURCE_INSTANCE" --arg installation "$(yq -er '.installation' "$VALUES")" '
    .kind == "PaperlessApplication" and .spec.identity == {instance:$instance,installation:$installation} and
    .status.backup.phase == "Published"' "$SOURCE_DIR/backup-result.json" >/dev/null
  EXPECTED_SNAPSHOT=$(jq -er '.status.backup.snapshotID | select(test("^[a-f0-9]{64}$"))' "$SOURCE_DIR/backup-result.json")
else
  EXPECTED_SNAPSHOT=$(SOURCE_INSTANCE="$SOURCE_INSTANCE" yq -er '.operations.recovery.points[strenv(SOURCE_INSTANCE)].selected.snapshot' "$VALUES")
fi
```

If recovering from a secondary, use its verified snapshot ID and repository bindings, not the primary ID. The next step retains that snapshot at `operations.recovery.points.<instance>.selected` against the target deployment. Keep receipts until the binding and snapshot are independently retained. This identifies the reconstruction input, not source retirement or target acceptance.

Continue to [Prepare the independent target](#prepare-the-independent-target). Use the next section only if abandoning the switch.

### Abandon a switch before production activation

First establish that the target has not accepted production work or caused production effects and cannot do so while the source resumes. Stop any prepared target and confirm termination. If production effects may have occurred, keep the source stopped and reconcile authority and data before deciding how to recover. The package does not inspect another installation.

If a target was prepared, remove its operator-owned review route in the target-administration terminal after confirming its stop:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" delete ingress/paperless-review --ignore-not-found --wait=true
kubectl --context "$KUBE_CONTEXT" -n "$NS" delete middleware/paperless-review --ignore-not-found
```

Return to the original source-administration terminal and [load the source context](#load-retained-context). With `pass`, run the retargeting block at [Recover working inputs on a replacement](#recover-working-inputs-on-a-replacement) in that source context to restore its working-file destinations without changing owners or encrypted entries. Then [prepare the chart-backed operation](#prepare-a-chart-backed-operation) and [validate and retrieve the source inputs](#validate-and-retrieve-required-inputs). Require files that match custody before rotation or resumption. Without `pass`, use the source's retained inputs. Start only the intact source:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" patch paperlessapplication/paperless \
  --type=merge -p '{"spec":{"running":true}}'
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
  --for=condition=Ready --timeout=30m
```

Start does not enable ingress or select the production route. It does not repair a genuinely incomplete restore/migration. The old point remains a historical backup, not proof of later source work; a later switch requires a new final capture.

With the target confirmed stopped and the intact source Ready, [prepare the source's chart-backed operation](#prepare-a-chart-backed-operation). If DNS was moved, restore the hostname to the source ingress, retaining its existing TLS Secret and issuer selection; use the source release's matching TLS procedure if repair is needed. Restore the source's ordinary route and saved schedule:

```bash
BACKUP_SCHEDULE=$(cat "$INSTALL_DIR/backup-schedule-before-operation")
export BACKUP_SCHEDULE
yq -i '.operations.deployments[strenv(DEPLOYMENT)].ingressEnabled = true |
  .services[strenv(INSTANCE)].backup.schedule = strenv(BACKUP_SCHEDULE)' "$VALUES"
helm upgrade "$RELEASE" "$CHART" --server-side=false --kube-context "$KUBE_CONTEXT" -n "$NS" --reset-values -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --wait=legacy --timeout=5m
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
  --for=condition=Ready --timeout=30m
```

Verify the source's [native health and useful behavior](#verify-useful-behavior) through its actual HTTPS address, and verify the restored schedule. An originally empty schedule remains manual-only. Only then remove this operation's temporary schedule input so a later switch records the then-current schedule:

```bash
rm "$INSTALL_DIR/backup-schedule-before-operation"
```

### Prepare the independent target

Choose an unused deployment and namespace on a compatible target cluster. Keep the instance and static service settings, not source run intent, Kubernetes ownership, CR status or operation records. The target release runs the required restore and native migration. Namespaces may coexist only if their cluster-wide APIs are compatible; otherwise use a separate cluster.

```bash
{
export DEPLOYMENT="${TARGET_DEPLOYMENT:-paperless-replacement}"
export TARGET_CLUSTER=cluster-2
export TARGET_NAMESPACE=paperless-green
export SOURCE_DEPLOYMENT SOURCE_DIR
INSTANCE=$(yq -er '.deployments[strenv(SOURCE_DEPLOYMENT)].instance' "$VALUES")
export INSTANCE
yq -e '.packages[strenv(TARGET_PACKAGE)] == null or
  (.packages[strenv(TARGET_PACKAGE)].version == strenv(TARGET_PACKAGE_VERSION) and
   .packages[strenv(TARGET_PACKAGE)].chart == "oci://ghcr.io/bartlapp/bartl-paperless")' "$VALUES" >/dev/null
: "${EXPECTED_SNAPSHOT:?Select the verified snapshot in the configured repository}"
EXPECTED_SNAPSHOT="$EXPECTED_SNAPSHOT" yq -i '.operations.recovery.points[strenv(INSTANCE)].selected = {
  "deployment": strenv(DEPLOYMENT), "snapshot": strenv(EXPECTED_SNAPSHOT)
} | .deployments[strenv(DEPLOYMENT)] = {
  "instance": strenv(INSTANCE), "cluster": strenv(TARGET_CLUSTER),
  "namespace": strenv(TARGET_NAMESPACE), "release": "paperless", "package": strenv(TARGET_PACKAGE)
} | .packages[strenv(TARGET_PACKAGE)] = (.packages[strenv(TARGET_PACKAGE)] // {
  "version": strenv(TARGET_PACKAGE_VERSION), "chart": "oci://ghcr.io/bartlapp/bartl-paperless"
}) | .operations.deployments[strenv(DEPLOYMENT)] = {"ingressEnabled": false} |
  .services[strenv(INSTANCE)].backup.schedule = ""' "$VALUES"
TARGET_DIR="$WORK_DIR/clusters/$TARGET_CLUSTER/applications/$INSTANCE/deployments/$DEPLOYMENT"
mkdir -p "$TARGET_DIR" "$WORK_DIR/packages/$TARGET_PACKAGE"
(
  set -o noclobber
  printf 'source_env ../../../../.envrc\nload_deployment "%s"\n' "$DEPLOYMENT" > "$TARGET_DIR/.envrc"
)
if [ ! -d "$WORK_DIR/packages/$TARGET_PACKAGE/$TARGET_PACKAGE_VERSION" ]; then
  mv "$TARGET_STAGE/bartl-paperless" "$WORK_DIR/packages/$TARGET_PACKAGE/$TARGET_PACKAGE_VERSION"
fi
rm -r "$TARGET_STAGE"
direnv allow "$TARGET_DIR"
cd "$TARGET_DIR"
}
```

At the next prompt, use the target context loaded by direnv. Keep `SOURCE_DIR` and its saved schedule through activation. Size the empty target claims for restored data and staging, as for [new deployment](#configure-a-new-deployment).

```bash
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
kubectl --context "$KUBE_CONTEXT" get nodes,storageclass
kubectl --context "$KUBE_CONTEXT" create namespace "$NS"
for entry in storage:10Gi database:5Gi broker:1Gi staging:20Gi; do
  role=${entry%:*}; size=${entry#*:}
  name=$(ROLE="$role" yq -er '.storage.claims[strenv(INSTANCE)][strenv(ROLE)].claimName' "$INSTALL_DIR/paperless-connections.yaml")
  kubectl --context "$KUBE_CONTEXT" -n "$NS" create -f - <<EOF
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: $name
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: $size
EOF
done
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc
mkdir -p "$INSTALL_DIR/protected"
if ! yq -e '.credentials.passStore != null' "$VALUES" >/dev/null; then
  for key in secret-key database-password; do
    cp "$SOURCE_DIR/protected/$key" "$INSTALL_DIR/protected/$key"
  done
  if [ -f "$SOURCE_DIR/protected/oidc-client-secret" ]; then
    cp "$SOURCE_DIR/protected/oidc-client-secret" "$INSTALL_DIR/protected/oidc-client-secret"
  fi
fi
if [ -d "$SOURCE_DIR/protected/client-ca" ]; then
  cp -R "$SOURCE_DIR/protected/client-ca" "$INSTALL_DIR/protected/client-ca"
fi
```

With the selected `pass` store, now run [Recover working inputs on a replacement](#recover-working-inputs-on-a-replacement) in this target shell before any runtime Secret creation. It retrieves the original encrypted values directly to the target, without requiring source plaintext. Later OIDC rotation reads this retargeted binding. Standalone operators verify independent custody of the copied originals.

For a surviving secondary, select its URL in `backup.repository` or refresh the composed binding. For either surviving endpoint, supply its retained repository inputs in the target `repository/` directory. [Supply repository credentials](#supply-repository-credentials) describes the files and permissions; do not repeat its Secret creation. Use the selected repository's snapshot ID.

Refresh the target declarations after selecting the repository, then create its scoped Secrets.

```bash
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
yq -r '.credentials.bindings[strenv(INSTANCE)] |
  [.backupReader.secretName, .backupWriter.secretName] | unique | .[]' \
  "$INSTALL_DIR/paperless-connections.yaml" |
while IFS= read -r name; do
  kubectl --context "$KUBE_CONTEXT" -n "$NS" create secret generic "$name" \
    --from-file="$INSTALL_DIR/repository/"
done
```

In the target context, [render configuration](#render-configuration) with those declarations and retained inputs. Do not create a bootstrap Secret for restored state. [Prepare the TLS Secret](#prepare-the-tls-secret) before installation with the selected certificate provider and CA trust, including staging trust if used. Leave ingress disabled.

Inspect the target ingress and point the authorized hostname to it. Require authoritative/public DNS and no conflicting AAAA before production activation; the application route remains disabled:

```bash
kubectl --context "$KUBE_CONTEXT" -n kube-system get service traefik -o wide
INGRESS_IPV4=$(kubectl --context "$KUBE_CONTEXT" -n kube-system get service traefik \
  -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
printf '%s\n' "$PAPERLESS_HOST"
dig "$PAPERLESS_HOST" A +trace
dig @1.1.1.1 +short "$PAPERLESS_HOST" A
dig @8.8.8.8 +short "$PAPERLESS_HOST" A
```

For hosting.de, when an independently retained source assignment is already available, set `DNS_HOST="$PAPERLESS_HOST"`, `DNS_IPV4="$INGRESS_IPV4"` and `DNS_SOURCE_IPV4` to that assignment, then follow Base's [Change a service address](https://github.com/bartlapp/base-k3s/blob/main/README.md#change-a-service-address). Preserve record ID/TTL and complete its publication/client-route verification before returning here.

### Reconstruct, review and activate

For this cutover sequence, the source is stopped and withdrawn from writes, or independently prevented from serving and causing production effects. In the target context, run only the one-time resource creation block under [Install and verify](#install-and-verify) with explicit new run intent. Keep ordinary routing off and install:

```bash
helm install "$RELEASE" "$CHART" --server-side=false --kube-context "$KUBE_CONTEXT" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --wait=legacy --timeout=5m
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless --for=condition=Ready --timeout=30m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json | \
  jq -e '.metadata.generation as $g | .status.observedGeneration == $g and
    any(.status.conditions[]; .type == "Ready" and .status == "True" and .observedGeneration == $g)'
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json > "$INSTALL_DIR/recovery-result.json"
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc -o json > "$INSTALL_DIR/target-pvc.json"
```

Inspect `status.operation`, `status.operations` and native Job results. Require the selected repository and full snapshot ID, expected native version, and independent claim UIDs and backing volumes. Ready after an empty initialization is not recovery. If reconstruction fails, retain diagnostics and use an independent empty target; never clear markers or replay an ambiguous restore.

#### Open restricted review access

The target ingress must preserve client source addresses for the allowlist. Base provides this; an equivalent supplied cluster must do so too. Confirm source withdrawal and that no ordinary route serves this hostname. Create the operator-owned review Ingress and namespace-local allowlist below. The controller-owned `paperless` Ingress must remain absent. Rendering the TLS and ingress class settings does not enable a route.

```bash
export REVIEW_CIDR=203.0.113.10/32  # Replace with the authorized reviewer's actual source CIDR.
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait ingress/paperless --for=delete --timeout=5m
kubectl --context "$KUBE_CONTEXT" get ingress --all-namespaces
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/review-connections.yaml"
TLS_SECRET=$(yq -er '.credentials.bindings[strenv(INSTANCE)].tls.secretName' "$INSTALL_DIR/review-connections.yaml")
INGRESS_CLASS=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.ingressClass' "$INSTALL_DIR/review-connections.yaml")
kubectl --context "$KUBE_CONTEXT" -n "$NS" create -f - <<EOF
apiVersion: traefik.io/v1alpha1
kind: Middleware
metadata:
  name: paperless-review
spec:
  ipAllowList:
    sourceRange: ["$REVIEW_CIDR"]
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: paperless-review
  annotations:
    traefik.ingress.kubernetes.io/router.entrypoints: websecure
    traefik.ingress.kubernetes.io/router.middlewares: "$NS-paperless-review@kubernetescrd"
spec:
  ingressClassName: "$INGRESS_CLASS"
  tls:
    - hosts: ["$PAPERLESS_HOST"]
      secretName: "$TLS_SECRET"
  rules:
    - host: "$PAPERLESS_HOST"
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: paperless
                port:
                  number: 8000
EOF
printf '%s\n' "$PAPERLESS_URL"
```

On the allowed reviewer client, use the printed `PAPERLESS_URL` and selected CA trust. The reviewer does not need cluster or provider credentials.

```bash
# Wait for Traefik to install both the route and its certificate.
# Each read-only attempt must pass certificate and hostname verification.
curl --fail --silent --show-error --output /dev/null --max-time 10 \
  --retry 30 --retry-delay 2 --retry-max-time 60 --retry-all-errors "$PAPERLESS_URL"
```

If this check fails, retain the error and inspect the address and certificate actually used by the reviewer:

```bash
curl --verbose --output /dev/null --max-time 10 "$PAPERLESS_URL"
```

Have the target administrator compare the reviewer's resolved address with the target ingress. If the reviewer's resolver cached the predecessor, let the old TTL expire and retry with the same URL and trust. If the address is correct, inspect the route and certificate. Do not add a default self-signed ingress certificate as a trust root.

Require trusted HTTPS from the reviewer address and HTTP 403 from an independent ordinary source, including a request with a forged `X-Forwarded-For` header naming the reviewer. With no `ipStrategy` configured, the allowlist uses the connection source address. Verify the deployed Middleware and other hostname routes if this fails; do not broaden the allowlist. Ordinary ingress and schedules stay disabled throughout review.

#### Check recovered data and capture new work

From the allowed address, check the selected point's documents, metadata, grants, search and workflows. Verify fresh local or OIDC login and retained API credentials. [Recover a token](#oidc-mfa-and-token-recovery) only if a consumer needs its existing value again. Complete [records review](#records-after-restore) before affected use resumes. Ingest a permitted test document and verify processing, search and download. Keep review work isolated from production effects.

In the original target-administration terminal, [capture and publish](#capture-publication-and-retry). Require the new point to include the test work. Verify there are no unapproved production effects, then compare the retained reconstruction, claim and backup results in that same shell:

```bash
# Compare native reconstruction and subsequent backup.
set -euo pipefail
EXPECTED_SNAPSHOT=$(INSTANCE="$INSTANCE" yq -er '.operations.recovery.points[strenv(INSTANCE)].selected.snapshot' "$VALUES")
test "$(INSTANCE="$INSTANCE" yq -er '.operations.recovery.points[strenv(INSTANCE)].selected.deployment' "$VALUES")" = "$DEPLOYMENT"
test "$(DEPLOYMENT="$DEPLOYMENT" yq -er '.deployments[strenv(DEPLOYMENT)].instance' "$VALUES")" = "$INSTANCE"
INSTALLATION=$(yq -er '.installation' "$VALUES")
jq -e --arg instance "$INSTANCE" --arg installation "$INSTALLATION" '
  .kind == "PaperlessApplication" and .spec.identity == {instance:$instance,installation:$installation}' \
  "$INSTALL_DIR/recovery-result.json" >/dev/null
jq -e --arg snapshot "$EXPECTED_SNAPSHOT" '
  .metadata.uid as $uid | [.status.operations[]?,.status.operation?] |
  any(. != null and .phase == "Succeeded" and .result.state == "Recovery" and
    .result.applicationUID == $uid and .result.operation == .id and .result.snapshotID == $snapshot)' \
  "$INSTALL_DIR/recovery-result.json" >/dev/null
jq -e --arg instance "$INSTANCE" --arg installation "$INSTALLATION" '
  .spec.identity == {instance:$instance,installation:$installation} and .status.backup.phase == "Published"' \
  "$INSTALL_DIR/backup-result.json" >/dev/null
test "$(jq -er '.metadata.uid' "$INSTALL_DIR/backup-result.json")" = \
  "$(jq -er '.metadata.uid' "$INSTALL_DIR/recovery-result.json")"
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc -o json > "$INSTALL_DIR/current-pvc.json"
jq -en --slurpfile application "$INSTALL_DIR/recovery-result.json" \
  --slurpfile before "$INSTALL_DIR/target-pvc.json" --slurpfile after "$INSTALL_DIR/current-pvc.json" '
  [$application[0].spec.claims[]] as $claims |
  def bindings: [.items[] | select(.metadata.name as $name | $claims | index($name)) |
    {claim:.metadata.name,uid:.metadata.uid,volume:.spec.volumeName,phase:.status.phase}] | sort_by(.claim);
  ($before[0] | bindings) as $old | ($after[0] | bindings) as $current |
  ($old | length) == ($claims | length) and ($current | length) == ($claims | length) and
  all($old[]; . as $prior | any($current[];
    .claim == $prior.claim and .uid == $prior.uid and .volume == $prior.volume and
    .phase == "Bound" and (.volume | type == "string" and length > 0)))' >/dev/null
```

Keep the selected snapshot, target deployment/package/cluster bindings and protected-input references independently available. The retained selection is the point reconstructed, not the subsequent backup. Native output files support comparison; do not copy PVC identities, acceptance flags or timings into the installation record.

#### Activate production access

Only after acceptance, records approval and independently confirmed source exclusion, restore approved production dependencies. Leave the source stopped. Remove the operator-owned review route before enabling ordinary ingress and restoring the saved schedule. An originally empty schedule remains manual-only.

```bash
BACKUP_SCHEDULE=$(cat "$SOURCE_DIR/backup-schedule-before-operation")
export BACKUP_SCHEDULE
kubectl --context "$KUBE_CONTEXT" -n "$NS" delete ingress/paperless-review --wait=true
kubectl --context "$KUBE_CONTEXT" -n "$NS" delete middleware/paperless-review
yq -i '.operations.deployments[strenv(DEPLOYMENT)].ingressEnabled = true |
  .services[strenv(INSTANCE)].backup.schedule = strenv(BACKUP_SCHEDULE)' "$VALUES"
helm upgrade "$RELEASE" "$CHART" --server-side=false --kube-context "$KUBE_CONTEXT" -n "$NS" --reset-values -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --wait=legacy --timeout=5m
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless --for=condition=Ready --timeout=10m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json |
  jq -e '.metadata.generation as $g | .status.observedGeneration == $g and
    any(.status.conditions[]; .type == "Ready" and .status == "True" and .observedGeneration == $g)'
```

Verify ordinary access and the restored schedule before removing `"$SOURCE_DIR/backup-schedule-before-operation"`. Keep that temporary input independently available while recovery is unfinished; in another shell select the same source-input directory before activation.

If activation or its acknowledgement was interrupted, [inspect the existing target](#resume-an-interrupted-recovery) and confirm source withdrawal still holds. A review route alone permits only review; ordinary target ingress permits production; neither route means an outage. Confirm live application state, PVC bindings and useful service at the production address, not just DNS or an earlier command result. Do not cancel source withdrawal if the target may have accepted production work or caused effects.

### Resume an interrupted recovery

Select the existing target deployment's [retained context](#load-retained-context), not a new placement. Read its selected snapshot input without requiring source access or old receipts:

```bash
set -euo pipefail
EXPECTED_SNAPSHOT=$(INSTANCE="$INSTANCE" yq -er '.operations.recovery.points[strenv(INSTANCE)].selected.snapshot' "$VALUES")
test "$(INSTANCE="$INSTANCE" yq -er '.operations.recovery.points[strenv(INSTANCE)].selected.deployment' "$VALUES")" = "$DEPLOYMENT"
helm status "$RELEASE" --kube-context "$KUBE_CONTEXT" -n "$NS" -o json
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o yaml
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pods,jobs,services,ingresses,middlewares -o wide
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc -o json |
  jq '.items[] | {name:.metadata.name,uid:.metadata.uid,volume:.spec.volumeName,phase:.status.phase}'
```

Check the selected reconstruction point, native operation outcomes, storage ownership, source exclusion and actual allowed/denied HTTPS behavior against the retained deployment, package, claim and Secret bindings. If live state and native history do not establish reconstruction or current authority, stop; DNS and missing receipts cannot resolve that uncertainty.

If ordinary access is already active, check useful HTTPS, System Status and the schedule without replaying reconstruction or activation. If access remains restricted, [resume activation](#activate-production-access) only after the native, useful-behavior and records checks and independent source exclusion. A lost acknowledgement is not a reason to recreate the target or retire the source again. If either deployment may have accepted production work, keep the source retired and resolve authority before making changes.

After verified production activation, retain source diagnostics and the final point. Load the source context and [remove its release](#remove-the-release) under the installation's data-retention decision. Disposal is neither a target prerequisite nor a way to cancel the switch.

### Recover working inputs on a replacement

In the selected replacement context, update the working-file destinations before retrieving the retained inputs. Keep encrypted entries, owners and additional consumers unchanged. Do not retarget inputs still needed at an independently active destination. Without `pass`, provide the retained files under the target `protected/` directory.

```bash
(
  set -euo pipefail
  case "$INSTALL_DIR" in "$WORK_DIR"/*) ;; *) exit 1 ;; esac
  for key in secret-key database-password oidc-client-secret; do
    INPUT_ID=$(yq -o=json '.protectedInputs // {}' "$VALUES" |
      jq -r --arg instance "$INSTANCE" --arg purpose "Paperless $key" '
        [to_entries[] | select(.value.owner == {kind:"service",id:$instance} and
          .value.purpose == $purpose)] |
        if length > 1 then error("Ambiguous input binding") else .[0].key // "" end') || exit 1
    if [ -n "$INPUT_ID" ]; then
      export INPUT_ID INPUT_DESTINATION="${INSTALL_DIR#"$WORK_DIR"/}/protected/$key"
      yq -e '.protectedInputs[strenv(INPUT_ID)].destination.file | type == "!!str"' "$VALUES" >/dev/null
      yq -i '.protectedInputs[strenv(INPUT_ID)].destination.file = strenv(INPUT_DESTINATION)' "$VALUES"
    fi
  done
)
```

#### Validate and retrieve required inputs

Use the selected deployment's current declarations. Run the [installation validator](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#check-changes-to-installationyaml), assemble the required set below, then select each `INPUT` for the source/destination and retrieval blocks under [Retrieve protected inputs](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#retrieve-protected-inputs). Existing deployments do not retarget before retrieval.

```bash
INPUT_KEYS=(secret-key database-password)
if yq -e '.oidc.requests[strenv(INSTANCE)] != null' "$INSTALL_DIR/paperless-connections.yaml" >/dev/null; then
  INPUT_KEYS+=(oidc-client-secret)
fi
REQUIRED_INPUTS=()
for key in "${INPUT_KEYS[@]}"; do
  INPUT=$(yq -o=json '.protectedInputs // {}' "$VALUES" |
    jq -er --arg instance "$INSTANCE" --arg purpose "Paperless $key" '
      [to_entries[] | select(.value.owner == {kind:"service",id:$instance} and
        .value.purpose == $purpose)] |
      if length == 1 then .[0].key else error("Missing or ambiguous required input") end') || exit 1
  REQUIRED_INPUTS+=("$INPUT")
done
```

Stop on missing bindings or mismatched files; do not overwrite them. Keep the original Paperless key. Bootstrap credentials stay at their original binding and are not delivered to restored state. Changing a bootstrap file does not reset a native administrator password; retain the current credential after a native change. Changing the database password requires a coordinated PostgreSQL role and client configuration change, not a new working file. Return to the procedure that sent you here.

## Records after restore

A restored point reflects records and security state at capture. Later deletions, holds, restrictions or identity changes are not in its audit history; a revoked or rotated token can become valid again. After reconstruction in isolation, the responsible person checks independently surviving approvals, disposal records, correspondence or newer evidence and applies corrections through native administration before affected use resumes. This review is not a second technical startup authorization and does not apply to ordinary restart or scheduled capture.

If evidence is insufficient, keep affected access and processing closed and resolve the exception with the named records owner. Record the outcome and unresolved restrictions under the [installation contract's record-ownership rules](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-contract.md#what-must-we-remember), referencing protected evidence as needed. Use existing evidence; create a new decision file only for a demonstrated gap.

## Remove the release

Load [retained context](#load-retained-context), retain diagnostics and [stop the application](#stop). Confirm all dedicated execution has ended and the required recovery point and credentials will survive removal. Keep the controller available through finalization.

For permanent retirement, capture the installed hostname and TLS binding **before** deleting the application. Read the actual resource even if local declarations are missing; shared settings may already describe a replacement.

```bash
REMOVAL_APPLICATION=$(kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json)
PAPERLESS_HOST=$(printf '%s' "$REMOVAL_APPLICATION" | jq -er '.spec.ingress.host | strings | select(length > 0)')
TLS_SECRET=$(printf '%s' "$REMOVAL_APPLICATION" | jq -er '.spec.ingress.tlsSecret | strings | select(length > 0)')
export TLS_HOST="$PAPERLESS_HOST"
export DNS_HOST="$PAPERLESS_HOST"
export KUBE_CONTEXT NS TLS_SECRET
```

Keep these inputs through finalization and cleanup. For an absent or unavailable source, use independently retained, verified hostname and TLS bindings and go to [Clean up a retired placement](#clean-up-a-retired-placement), inspecting the exact provider assignments there. Stop if identity or ownership is uncertain. Do not restart the source, guess from current DNS, use replacement settings or treat lost access as authority to uninstall.

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" delete paperlessapplication/paperless --wait=true --timeout=10m
helm uninstall "$RELEASE" --kube-context "$KUBE_CONTEXT" -n "$NS" --cascade=foreground --wait --timeout=5m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc,secrets
```

Finalization removes owned execution and access but retains claims, data, Secrets and claim-owner annotations. Recover on independent storage, not by adopting claims or clearing markers. Do not bypass finalizers or delete the controller or namespace first. A timeout does not authorize force deletion.

### Clean up a retired placement

Use the recorded hostname and TLS bindings of the retired placement; missing verified inputs block namespace or cluster disposal. Namespace/PVC deletion needs a separate data-disposition decision. Do not delete shared CRDs, external services or backup history as part of application removal.

Follow Base's [application certificate removal](https://github.com/bartlapp/base-k3s/blob/main/docs/k3s.md#remove-application-certificate) with issuer, controller, webhook and keys still available for challenge cleanup. Then [remove unused service DNS assignments](https://github.com/bartlapp/base-k3s/blob/main/README.md#remove-unused-service-dns-assignments) for `PAPERLESS_HOST`. Leave names and certificates used by a replacement. Remove only inspected, exclusively owned DNS values and confirm absence at the provider and in authoritative/public DNS.

Keep protected-input records and encrypted entries needed by retained history or a replacement. Before separately authorized removal of a service/deployment record, inspect its protected-input owners and consumers. Preserve referenced owners or deliberately remove only obsolete references; keep encrypted entries and references still needed elsewhere. Run the [installation validator](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-manual.md#check-changes-to-installationyaml); dangling owners or consumers block completion.

## State boundary

One complete Restic snapshot contains a native PostgreSQL custom-format dump and owned files, with a format-2 inventory, hashes, logical identity and source version. Capture closes intake, stops the scheduler and consumer, waits for empty queues and no active, reserved or scheduled tasks, ends writer descendants and waits for database sessions. It takes the dump and files with writers stopped. Unsettled intake or scratch inputs block capture; a dump alone is not a usable point.

| Mutable state                                                                                                                                                                                    | Capture and reconstruction boundary                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PostgreSQL metadata, document versions/relationships, users/passwords/groups/grants, workflow definitions and execution history, task outcomes, settings, social identity and MFA authenticators | Native `pg_dump`/`pg_restore`, then automatic native migrations. All application tables and native timestamp precision are retained. Audit history includes what the source actually recorded; capture does not create missing history.                                                                                                                                              |
| Originals, version files, archive renditions, thumbnails and share-link bundles                                                                                                                  | Owned media copied under the same stopped-writer boundary; inventory sizes and SHA-256 hashes verified before reconstruction.                                                                                                                                                                                                                                                        |
| Consume directory, API/browser scratch inputs and Redis queued/unacknowledged work                                                                                                               | Pending inputs persist on owned storage. `PAPERLESS_SCRATCH_DIR` selects `/usr/src/paperless/data/scratch`; native initialization sets permissions and native processing cleans completed inputs. Capture requires settled work and refuses unresolved inputs. A successful point contains completed work; reconstruction uses empty target Redis, not replay of predecessor queues. |
| Search index and derived classifier data                                                                                                                                                         | Owned data is retained. The chart pins both immutable runtimes. It restores a 3.3.0 point with its matching runtime, then 3.3.1 updates the Tantivy index from schema 3 to 4 before admission. This is not a new Django database migration.                                                                                                                                          |
| DRF API tokens and Django browser sessions                                                                                                                                                       | Retained in the database, subject to native expiry and the original Paperless key. Later revocations, rotations, logout and permission changes require recovery review.                                                                                                                                                                                                              |
| Paperless secret key, configuration, TLS, selected OIDC inputs, backup credentials/encryption key                                                                                                | Independently retained inputs, not available solely inside the encrypted point. External services retain their own authority.                                                                                                                                                                                                                                                        |
| Capture staging and local binding/transition records                                                                                                                                             | Target-local coordination and publication retry, excluded from reconstructed application state. The package's `bartl_binding` table is excluded from the dump; the target creates its own database/file binding. Replacement never copies predecessor operation records, runtime intent or Kubernetes ownership.                                                                     |

Shared databases/brokers and optional DB read caching are outside the supported profile.

## Configuration reference and qualification

The selected chart archive ships the schema and static defaults. Under `services.<instance>`, configure only the settings this deployment needs:

| Area                            | Fields                                                                                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host and ingress                | `hostname`, `ingress.enabled`, `ingress.className`, `ingress.tlsSecret`                                                                                               |
| Storage and application Secrets | `claims.{storage,database,broker,staging}`, `configurationSecret`, `bootstrapSecret`                                                                                  |
| Identity                        | `identityProvider` or `oidc.issuer`; optional `oidc.clientId`, `oidc.providerId`, `oidc.name`                                                                         |
| Backup                          | `backup.repository` or `backup.endpoint`; `backup.enabled`, `backup.readerSecret`, `backup.writerSecret`, `backup.schedule`, `backup.timeZone`, `backup.drainSeconds` |

Unknown selected-service fields fail, including obsolete `tls`, `running`, `replicas` and native-version overrides. Deployment selection checks namespace, Helm release and package version; its only operation override is `ingressEnabled` for routing. Live run intent is not stored in `VALUES`.

Render declarations to inspect effective endpoints, dependency requests, credential bindings and claims, including hostname and TLS binding with ingress disabled. Refresh derived bindings when inputs change. Render the configuration environment separately and add protected values locally, never to `VALUES`.

Use the [Paperless release record](https://github.com/bartlapp/bartl-paperless/releases) matching the selected chart for exact artifacts, qualified behavior and limits. The [integration tests](https://github.com/bartlapp/bartl-app/blob/main/tests/integration/README.md) exercise combinations of packages and are not required for standalone operation.

## Maintainer procedures and evidence

### Offline regressions

Run these checks from the package checkout:

```bash
go test ./...
uv run --no-project --with requests==2.33.0 --with cryptography==50.0.0 python -m unittest discover -s tests -v
node tests/chart.mjs
```

The client-CA regression uses an ephemeral local HTTPS server to check native Requests GET/POST, unchanged default rejection, hostname enforcement and missing/invalid bundles. Its dependency pins match the supported 3.3.1 upstream lock. It does not qualify a running OIDC service; repeat fresh OIDC login against the selected complete bundle using the exact candidate controller/runtime artifacts.

### Qualify the released path

Exercise every applicable [contract case](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#how-to-demonstrate-conformance) with the exact artifacts. Cover first initialization with no repository and with an empty repository, restart without backup access, durable intent across static changes and controller restart, independent component restart, whole stop and consistent capture. Reconstruct without the source, exercise the native search-schema transition, and confirm new work by reconstructing its subsequent point. Exercise observation, lookup, integrity and native failures, publication retry, conflicting work and stale completion, isolation across restart after interrupted transitions, independent-target retry and external state protection. Compare original, version and rendition bytes, metadata, grants, workflows and search. Qualify OIDC and MFA when selected; local login does not need Keycloak.

Operator cutover, returning-source handling and interrupted production activation follow the contract's [service-authority boundary](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#service-authority-and-promotion); they are not blanket package-acceptance cases. Package qualification still exercises its own stop, status, failure and retry behavior above.

### Workflow history

For the workflow-history regression, ingest a synthetic document titled `Synthetic workflow history`. From the package checkout run preparation against the source, then capture and reconstruct through the package. Run verification against the reconstructed target without changing its workflow history:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec -i deployment/paperless -- \
  env WORKFLOW_CHECK=prepare uv run --no-project python manage.py shell < tests/workflow-history.py
# After package reconstruction, select the target's retained context.
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec -i deployment/paperless -- \
  env WORKFLOW_CHECK=verify uv run --no-project python manage.py shell < tests/workflow-history.py
```

### Pending uploads and capture

For pending uploads, occupy the native worker with known bounded work, accept additional API/browser inputs and retain each returned task ID and original file. Supply `url`, `tokenFile` and `uploads` in a protected JSON file; each upload identifies `task`, `originalFile`, synthetic `title`, expected `owner` and `tags`. Establish that these tasks are pending before interruption, then verify task success, original bytes and metadata after each independent application restart, scale-to-zero cycle and whole stop/start:

```bash
node tests/pending-uploads.mjs pending /protected/pending-inputs.json
# Perform the selected native lifecycle operation.
node tests/pending-uploads.mjs verify /protected/pending-inputs.json
```

Use the supplied CA bundle through `NODE_EXTRA_CA_CERTS` when needed. The verifier waits up to 3,900 seconds by default, allowing native Redis redelivery after an interrupted worker; it neither shortens native visibility timeouts nor republishes tasks. Retain task, broker and scratch diagnostics when work is interrupted. Also initiate capture during known active/pending ingestion: require either completed consistent work or visible refusal with inputs retained. Verify atomic backup plus ordinary stop, no post-capture writer resumption, publication retry without starting the source, stop persistence across controller restart, ordinary explicit start and a new usable point after resumed work.

### Disposable library fixture

For the repeatable fixture, start with an empty disposable library and a provisioned non-administrator native user (local or selected OIDC). The preparer creates a reader group, a denied user without document grants, a document-added assignment workflow and a synthetic root with a second file version. It retains originals and native archive PDF renditions separately; it does not alter startup or capture.

```bash
export PAPERLESS_READER=reader-proof  # The actual provisioned native username.
export LIBRARY_WORK="$WORK_DIR/.access/$INSTANCE"
mkdir -p "$LIBRARY_WORK"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_ADMIN=$(cat "$INSTALL_DIR/protected/bootstrap-user")
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec deployment/paperless -c paperless -- \
  uv run --no-project python manage.py drf_create_token "$PAPERLESS_ADMIN" |
  jq -Rer 'select(startswith("Generated token ")) |
    capture("^Generated token (?<token>[0-9a-f]+) for user ").token' > "$LIBRARY_WORK/admin-token"
jq -n --arg url "$PAPERLESS_URL" --arg token "$LIBRARY_WORK/admin-token" \
  --arg reader "$PAPERLESS_READER" --arg output "$LIBRARY_WORK/library" \
  '{url:$url,adminTokenFile:$token,readerUsername:$reader,outputDir:$output}' > "$LIBRARY_WORK/library-setup.json"
```

From the package source checkout, with Node.js 22 and the selected validating CA bundle supplied through `NODE_EXTRA_CA_CERTS` when needed:

```bash
node tests/prepare-library.mjs "$LIBRARY_WORK/library-setup.json"
```

The output directory must be new. An interrupted preparation retains native resource IDs in `creation.json`; inspect those resources before cleanup or retry, rather than rerunning mutations over partial state. The script deliberately refuses existing documents, groups, tags, workflows or reader grants. Return to the selected deployment shell and supply the native API tokens:

```bash
for actor in admin reader denied; do
  if [ "$actor" = admin ]; then
    username=$(cat "$INSTALL_DIR/protected/bootstrap-user")
  else
    username=$(jq -er --arg actor "$actor" '.[$actor]' "$LIBRARY_WORK/library/usernames.json")
  fi
  kubectl --context "$KUBE_CONTEXT" -n "$NS" exec deployment/paperless -c paperless -- \
    uv run --no-project python manage.py drf_create_token "$username" |
    jq -Rer 'select(startswith("Generated token ")) |
      capture("^Generated token (?<token>[0-9a-f]+) for user ").token' > "$LIBRARY_WORK/token"
  jq --arg actor "$actor" --rawfile token "$LIBRARY_WORK/token" \
    '.[$actor] = ($token | rtrimstr("\n"))' "$LIBRARY_WORK/library/tokens.json" > "$LIBRARY_WORK/library/tokens.new.json"
  mv "$LIBRARY_WORK/library/tokens.new.json" "$LIBRARY_WORK/library/tokens.json"
done
rm "$LIBRARY_WORK/token"
```

Use the generated `library/library-inputs.json` for the checker below. Baseline it once after preparation; do not regenerate its expected state merely to pass a transition. After reconstruction, verify using the retained tokens rather than rotating or reissuing them. Keep the original fixture files and expected state for comparison. New work belongs to a subsequent explicitly selected baseline and recovery point.

Synthetic-library checks use:

```bash
node tests/check-library.mjs baseline /protected/library-inputs.json
node tests/check-library.mjs verify /protected/library-inputs.json
```

Only synthetic documents with titles beginning `Synthetic ` are allowed. Inputs contain `url`, `tokensFile` (admin/reader/denied test-role tokens), `expectedFile`, `fixturesDir`, `files` (route/file with optional actor/deniedActors), `searches` (query/ids with optional actor) and `readOnlyDocument`. Include required versions/renditions. Baseline precedes capture; verify follows each transition with recovered credentials. Keep inputs, tokens, expected state and raw output outside Git; retain exact artifacts, concise results and material limits [with the release](https://github.com/bartlapp/bartl-app/blob/main/docs/how-to-bartlize.md#keep-the-evidence-with-the-release).

## Building and publishing

Source/registry policy and authorization precede remote writes. Never reuse published versions, silently change existing visibility/access or rebuild after qualification. For chart-only changes, select a new chart version and retain the existing pinned runtime/controller images; package once and retain SHA256SUMS plus OCI/image identities with the release.

Controller or native-runtime changes require an authorized Linux amd64 builder with Podman, Skopeo, Helm, yq and sha256sum. From a clean source checkout, use Bash with `set -euo pipefail`; select and commit the new chart version before building. Choose exactly one build path below, with a new owned `OUT` directory, then continue with the shared custody and publication steps.

### Controller-only changes

When only the controller changes, retain the exact `images.runtime330` and `images.runtime331` pins in `chart/defaults.yaml`. Build only `Controller.Dockerfile`; retrieve and verify the unchanged runtimes by those digests instead of rebuilding them:

```bash
BUILD_SCOPE=controller
OUT=/protected/paperless-candidate
mkdir "$OUT"
OUT=$(cd "$OUT" && pwd)
git rev-parse HEAD > "$OUT/source-revision"
RELEASE=$(yq -r '.version' chart/Chart.yaml)
CONTROLLER=ghcr.io/bartlapp/bartl-paperless-controller:$RELEASE
podman build --platform linux/amd64 --format oci \
  -f Controller.Dockerfile -t "$CONTROLLER" .
skopeo copy --preserve-digests --digestfile "$OUT/paperless-controller.digest" \
  "containers-storage:$CONTROLLER" "oci:$OUT/paperless-controller:$CONTROLLER"
for native in 3.3.0 3.3.1; do
  image=$(yq -er ".images.runtime${native//./}" chart/defaults.yaml)
  skopeo copy --preserve-digests --digestfile "$OUT/paperless-$native.digest" \
    "docker://$image" "oci:$OUT/paperless-$native:retained"
  test "$(cat "$OUT/paperless-$native.digest")" = "${image##*@}"
done
export IMAGE_CONTROLLER="${CONTROLLER%:*}@$(cat "$OUT/paperless-controller.digest")"
cp -R chart "$OUT/chart"
yq -i '.controller.image = strenv(IMAGE_CONTROLLER)' "$OUT/chart/defaults.yaml"
cmp <(yq '.images' chart/defaults.yaml) <(yq '.images' "$OUT/chart/defaults.yaml")
yq '{"services": {"paperless": {"controller": {"image": .controller.image}, "images": .images}}}' \
  "$OUT/chart/defaults.yaml" > "$OUT/image-values.yaml"
helm package "$OUT/chart" --destination "$OUT"
(cd "$OUT" && sha256sum -- *.tgz *.digest image-values.yaml source-revision > SHA256SUMS)
```

### Native-runtime changes

When native runtime inputs change, build all three images through the existing full build:

```bash
BUILD_SCOPE=all
OUT=/protected/paperless-candidate
OUT="$OUT" bash build.sh
```

### Candidate custody and publication

Both image build paths produce three OCI image directories, a digest-pinned chart, `image-values.yaml`, image digests and `SHA256SUMS`. Controller-only builds retrieve unchanged runtimes; do not retag or republish them. Keep `BUILD_SCOPE` selected. Follow the [candidate custody procedure](https://github.com/bartlapp/bartl-app/blob/main/docs/how-to-bartlize.md#retain-the-candidate) to retain these exact bytes and source identity, then qualify without rebuilding or repackaging. Candidate upload and stable publication both need authorization; one authorization may cover both.

Before qualification, make changed images retrievable by their pinned digests without publishing the stable chart. With authorized registry access in `REGISTRY_AUTH_FILE`, select an unused candidate tag derived from this build's controller digest. Upload runtimes only for the full build:

```bash
RELEASE=$(yq -r '.version' "$OUT/chart/Chart.yaml")
CANDIDATE="candidate-$RELEASE-$(cut -d: -f2 "$OUT/paperless-controller.digest")"
if [ "$BUILD_SCOPE" = all ]; then
  skopeo copy --authfile "$REGISTRY_AUTH_FILE" --preserve-digests \
    "oci:$OUT/paperless-3.3.0" "docker://ghcr.io/bartlapp/bartl-paperless-runtime:3.3.0-$CANDIDATE"
  skopeo copy --authfile "$REGISTRY_AUTH_FILE" --preserve-digests \
    "oci:$OUT/paperless-3.3.1" "docker://ghcr.io/bartlapp/bartl-paperless-runtime:3.3.1-$CANDIDATE"
fi
skopeo copy --authfile "$REGISTRY_AUTH_FILE" --preserve-digests \
  "oci:$OUT/paperless-controller" "docker://ghcr.io/bartlapp/bartl-paperless-controller:$CANDIDATE"
```

Verify each registry manifest against its retained `.digest` and retain the chart/checksums and exact source identity in the package's draft release before relying on remote custody. Candidate operators need the supplied archive and its independently retained checksum, not a builder directory or source checkout. Select the supplied file:

```bash
export CANDIDATE_ARCHIVE=/absolute/path/to/supplied/bartl-paperless-0.4.0-rc.2.tgz
openssl dgst -sha256 "$CANDIDATE_ARCHIVE"
```

Compare the printed SHA-256 with the supplied checksum; stop on mismatch. At **Select cluster access and obtain the release**, replace only the registry-download block with:

```bash
mkdir -p "$WORK_DIR/packages"
CHART_STAGE=$(mktemp -d "$WORK_DIR/packages/.paperless.XXXXXX")
tar -xzf "$CANDIDATE_ARCHIVE" -C "$CHART_STAGE"
export PACKAGE_VERSION
PACKAGE_VERSION=$(helm show chart "$CHART_STAGE/bartl-paperless" | yq -er '.version')
```

For a new deployment, run the lifecycle and Secret-only TLS interface checks in **Select cluster access and obtain the release**, then continue at **Configure a new deployment**. For replacement, verify the selected candidate above, then replace only the `helm pull` command in [replacement acquisition](#recovery-and-replacement-upgrade) with:

```bash
tar -xzf "$CANDIDATE_ARCHIVE" -C "$TARGET_STAGE"
```

Continue with the following `TARGET_PACKAGE_VERSION` derivation and package selection; keep the operator's source-stop/access controls and application-acceptance steps unchanged. This is candidate qualification, not public-release acceptance. Exercise the maintainer cases above, including fresh OIDC with the supplied CA bundle. After qualification passes, publish the same images under unused release tags and the unchanged chart:

```bash
RELEASE=$(yq -r '.version' "$OUT/chart/Chart.yaml")
if [ "$BUILD_SCOPE" = all ]; then
  skopeo copy --authfile "$REGISTRY_AUTH_FILE" --preserve-digests \
    "oci:$OUT/paperless-3.3.0" "docker://ghcr.io/bartlapp/bartl-paperless-runtime:3.3.0-$RELEASE"
  skopeo copy --authfile "$REGISTRY_AUTH_FILE" --preserve-digests \
    "oci:$OUT/paperless-3.3.1" "docker://ghcr.io/bartlapp/bartl-paperless-runtime:3.3.1-$RELEASE"
fi
skopeo copy --authfile "$REGISTRY_AUTH_FILE" --preserve-digests \
  "oci:$OUT/paperless-controller" "docker://ghcr.io/bartlapp/bartl-paperless-controller:$RELEASE"
helm push "$OUT/bartl-paperless-$RELEASE.tgz" oci://ghcr.io/bartlapp \
  --registry-config "$REGISTRY_AUTH_FILE"
```

New package public visibility needs explicit approval. Verify anonymous chart/image acquisition, archive/manifest identities and actual runtime images. Retain exact qualification limits and provider cleanup/budget outcome; a source-only or offline result is not released-path qualification.

## Native sources

- [Exporter](https://github.com/paperless-ngx/paperless-ngx/blob/c4d1b0c7325ea8782d87c64b6738ac39d313df2e/src/documents/management/commands/document_exporter.py) and [importer](https://github.com/paperless-ngx/paperless-ngx/blob/c4d1b0c7325ea8782d87c64b6738ac39d313df2e/src/documents/management/commands/document_importer.py).
- [Token endpoint](https://github.com/paperless-ngx/paperless-ngx/blob/c4d1b0c7325ea8782d87c64b6738ac39d313df2e/src/paperless/views.py) and [inherited token acquisition](https://github.com/encode/django-rest-framework/blob/3.18.1/rest_framework/authtoken/views.py).
- [Native folder preparation](https://github.com/paperless-ngx/paperless-ngx/blob/c4d1b0c7325ea8782d87c64b6738ac39d313df2e/docker/rootfs/etc/s6-overlay/s6-rc.d/init-folders/run) and [nonrotating token administration](https://github.com/encode/django-rest-framework/blob/3.18.1/rest_framework/authtoken/management/commands/drf_create_token.py).
- [Paperless's pinned dependencies](https://github.com/paperless-ngx/paperless-ngx/blob/c4d1b0c7325ea8782d87c64b6738ac39d313df2e/uv.lock): django-allauth 65.16.1 and Requests 2.33.0. Allauth's [OIDC discovery/userinfo](https://github.com/pennersr/django-allauth/blob/65.16.1/allauth/socialaccount/providers/openid_connect/views.py), [token client](https://github.com/pennersr/django-allauth/blob/65.16.1/allauth/socialaccount/providers/oauth2/client.py) and [session factory](https://github.com/pennersr/django-allauth/blob/65.16.1/allauth/socialaccount/adapter.py) use Requests sessions. Requests' [environment selection](https://github.com/psf/requests/blob/v2.33.0/src/requests/sessions.py) and [TLS adapter](https://github.com/psf/requests/blob/v2.33.0/src/requests/adapters.py) select the supplied bundle instead of default roots and retain certificate/hostname verification; `SSL_CERT_FILE` alone is not the Requests handoff.
- [Native backup/update procedures](https://github.com/paperless-ngx/paperless-ngx/blob/c4d1b0c7325ea8782d87c64b6738ac39d313df2e/docs/administration.md), [search schema](https://github.com/paperless-ngx/paperless-ngx/blob/c4d1b0c7325ea8782d87c64b6738ac39d313df2e/src/documents/search/_schema.py) and [native startup reindex](https://github.com/paperless-ngx/paperless-ngx/blob/c4d1b0c7325ea8782d87c64b6738ac39d313df2e/docker/rootfs/etc/s6-overlay/s6-rc.d/init-search-index/run).

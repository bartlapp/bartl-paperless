# Bartlized Paperless

Paperless over HTTPS with PostgreSQL, Redis, automatic initialization/reconstruction, settled-work capture and native forward migration. Compatible external OIDC and HTTPS Restic services suffice; Keycloak and Bartlized Restic are optional independent packages.

New deployment: follow the steps below. Existing deployment: [resume access](#resume-an-existing-deployment), then select an operation. Use workstation Bash, keep tracing off and stop at a failed command. Creation is not a replay or partial-state repair program.

New installations resolve the latest stable chart through Helm. Use the procedure and release record matching that resolved version.

- [Install](#package-and-target), [resume](#resume-an-existing-deployment) and [operate](#stop-start-and-restart)
- [Capture](#capture-publication-and-retry), [recover and update by replacement](#recovery-and-replacement-upgrade)
- [Remove](#remove-the-release)

## Package and target

The maintained package targets Paperless 3.3.1, PostgreSQL 17.6, Redis 8.2.1 and Restic 0.19.1 through API `paperless.bartl.sh/v1alpha2`. Updates replace the installation on independent storage; in-place package/native upgrades and predecessor Kubernetes-resource adoption are not supported. Format-2 complete database/file backups from Paperless **3.3.0 and 3.3.1** are supported inputs. The target automatically restores with the matching immutable runtime, then performs the native 3.3.0 → 3.3.1 transition when necessary. Both runtime digests ship in the selected chart. This transition updates the Tantivy search schema from 3 to 4; it is not a new Django database migration. Other source versions, downgrades and format-1 document exports are refused. Format-1 exports omit workflow execution history and cannot provide complete application-state recovery.

Use the [operator tools](https://github.com/bartlapp/bartl-app/blob/main/docs/operator-workstation.md#check-the-workstation) and a Linux amd64 single-node K3s profile with enforced NetworkPolicy, Traefik in kube-system and four ReadWriteOnce claims. Storage must support POSIX permissions, locks, atomic rename and fsync. Native setup needs root; ordinary services use UID 1000. One namespace holds one release named paperless and no unrelated workloads. The supported profile has one container, one Celery worker/thread and local-path storage, not HA or multi-node RWO placement. [Base](https://github.com/bartlapp/base-k3s/blob/main/README.md) supplies this profile.

Supply its existing version-1 installation record, complete cluster/resource references and retained access. HTTPS consumes a prepared namespace-local Kubernetes TLS Secret; the chart does not issue certificates. API/browser intake and native metadata-assignment workflows are covered. Mail polling, remote OCR/AI, custom scripts and external-effect workflows need separate qualification. Do not override DJANGO_SETTINGS_MODULE or the controller-owned database/broker/concurrency topology.

Before relying on the service, agree interruption/data loss, source retirement, backup protection/retention, staging headroom and alert ownership. Captures interrupt HTTP access and retain complete database/file points without automatic pruning. Name the records-review owner and independently surviving evidence of later deletion/hold/access decisions. Complete database capture preserves native timestamp precision and security state at the selected point, not subsequent changes. Paperless-local MFA is not qualified; configured provider TOTP needs its own fresh-login check.

## Select cluster access and obtain the release

Use direnv-hooked Bash with the installation's existing `WORK_DIR`, `VALUES`, `CLUSTER_ID` and `KUBE_CONTEXT`. Enter its selected cluster directory; do not select another cluster for this service. For an equivalent externally supplied K3s cluster, use [supplied cluster access](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#use-supplied-cluster-access); no Hetzner machine records are required.

```bash
cd "$WORK_DIR/clusters/$CLUSTER_ID"
```

At the next prompt, resolve latest stable once. The interface check stops before installation configuration or cluster resources change if that release does not support this procedure. Unpublished-candidate acquisition belongs to the separate [maintainer procedure](#building-and-publishing), not this ordinary installation path:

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

Record the resolved chart/version and retain its matching procedure/release evidence with the installation configuration. The release record links the applicable procedure, including documentation corrections published without changing runtime artifacts. Resume and operate each deployment or prepared recovery target using its recorded artifact; never resolve latest again mid-operation. Retain independently obtainable immutable charts/images, configuration, Paperless key, selected identity inputs and repository credentials independently of the source; the normalized local chart cache is disposable.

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

Wait for the next prompt: direnv loads the recorded deployment and chart path. After the creation block above has initialized the service entry, set optional hostname, claims, TLS and backup schedule/time-zone choices under `services.<instance>`; do not precreate an entry before that block. Select identity and repository inputs at [Optional identity and backup](#optional-identity-and-backup), after this initial rendering. The package selects the native version. Runtime `running` and `replicas` belong only to the application resource, never services or deployment overrides. Render declarations from the selected static configuration:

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

Never inherit another target's kubeconfig. Declarations report public endpoints, credential bindings, optional OIDC/backup requests and claims; they neither issue credentials nor create dependencies.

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

WaitForFirstConsumer claims may stay Pending until scheduling. Logical installation/instance and claim names remain stable through reconstruction; target namespaces and PVC identities are independent.

## DNS and external TLS

Inspect the selected ingress address, create or deliberately update only the authorized hostname's DNS record, and correct conflicting AAAA records:

```bash
kubectl --context "$KUBE_CONTEXT" -n kube-system get service traefik -o wide
INGRESS_IPV4=$(kubectl --context "$KUBE_CONTEXT" -n kube-system get service traefik \
  -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
printf '%s\n' "$PAPERLESS_HOST"
dig "$PAPERLESS_HOST" A +trace
dig @1.1.1.1 +short "$PAPERLESS_HOST" A
dig @8.8.8.8 +short "$PAPERLESS_HOST" A
```

Require authoritative/public answers reaching this ingress before activating production access. Certificate preparation does not require a published application route.

For hosting.de, set `DNS_HOST="$PAPERLESS_HOST"` and `DNS_IPV4="$INGRESS_IPV4"` (or use the independently supplied ingress address). Complete Base's [initial service-DNS procedure](https://github.com/bartlapp/base-k3s/blob/main/README.md#prepare-service-dns), including publication verification, using the authorized zone and separate operator credential; return here for TLS. Other selected providers retain their native interface with the same ownership boundaries.

### Prepare the TLS Secret

Prepare the certificate before installing Paperless, including on an isolated recovery target with ingress disabled. The namespace already exists. Read the hostname and Secret binding from the selected chart's declarations:

```bash
export TLS_HOST TLS_SECRET
TLS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
TLS_SECRET=$(yq -er '.credentials.bindings[strenv(INSTANCE)].tls.secretName' "$INSTALL_DIR/paperless-connections.yaml")
```

For automated issuance and renewal, complete Base's [DNS-01 issuer preparation](https://github.com/bartlapp/base-k3s/blob/main/docs/k3s.md#prepare-dns-01-issuance) once per cluster, then follow [Prepare an application certificate](https://github.com/bartlapp/base-k3s/blob/main/docs/k3s.md#prepare-an-application-certificate) with `KUBE_CONTEXT`, `NS`, `TLS_HOST` and `TLS_SECRET` set in this workstation shell. That procedure creates the namespace-local certificate and waits for its Secret to be ready. If issuance is delayed, diagnose it through that shared procedure and finish it before continuing here; do not repeat application installation.

Alternatively, supply an independently issued certificate and key covering `TLS_HOST`; this path does not require cert-manager:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" create secret tls "$TLS_SECRET" \
  --cert="$INSTALL_DIR/tls/fullchain.pem" --key="$INSTALL_DIR/tls/key.pem"
```

No chart mode or issuer setting is needed. Keep the Secret available independently of application lifecycle; Traefik adopts its certificate updates. Continue with dependency preparation for a new installation, or return to the recovery procedure that sent you here.

## Retain application inputs

With the installation's selected `pass` store, declare the complete input set before preparing credentials: `secret-key`, `database-password`, `bootstrap-password`, and `oidc-client-secret` only when OIDC is selected. For each key, set `INPUT_KEY` explicitly and run this selection block:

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

Follow [Retain a protected input](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#retain-a-protected-input), skipping its interactive selection block. Validate all bindings before use. For genuinely new application keys/passwords, follow [Generate a genuinely new secret](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#generate-a-genuinely-new-secret) with the selected hex format. Existing entries are retrieved, never regenerated; existing supplied files use [Import an existing protected file](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#import-an-existing-protected-file). Provider-issued OIDC secrets use [Retain a supplied secret](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#retain-a-supplied-secret), not generation.

After encrypted readback succeeds, use [Retrieve protected inputs](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#retrieve-protected-inputs), preserving this required set and selecting each name as `INPUT` for its source/destination and retrieval blocks:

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

Retrieval verifies matching existing working files and refuses mismatches. Bootstrap username is a chosen nonsecret value, not another generated credential. Standalone operation without `pass` uses the same working files from independently decryptable custody; the native generation block below applies only to that path and genuinely new identities. Retain and verify custody before creating runtime Secrets.

## Optional identity and backup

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

Register that client at the provider. Select `INPUT_KEY=oidc-client-secret` at [Retain application inputs](#retain-application-inputs) before importing the provider's actual secret; use the shared supplied-secret checkpoint for a native response or import an already supplied file. Retrieve the verified value without a newline at `$INSTALL_DIR/protected/oidc-client-secret`. Standalone operators retain those same supplied bytes independently. Do not generate a replacement during resumption or recovery. No OIDC choice means no identity-provider dependency. Use the next section instead for composed Keycloak.

### Compose with an existing Keycloak

First install/resume and verify Keycloak through the version-bound README matching its recorded package version; its [release records](https://github.com/bartlapp/bartl-keycloak/releases) own the applicable artifacts and limits. Include DNS, TLS, credentials and useful login. Do not provision it again here. Supply its current nonsecret declaration file.

Starting condition: this consumer has no direct `oidc.issuer` override; composition selects the provider through `identityProvider`. Supply an authorized current master-realm administrator at `INSTALL_DIR/protected/keycloak-admin/{username,password}`, with usable `admin-cli` password grant and no interactive required actions. These credentials are preparation-only.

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

Keep this consumer shell open. In a separate direnv-hooked Bash terminal, run the printed `cd` command and wait for the next prompt to load the selected Keycloak deployment. Follow its [Prepare the recorded chart for Helm operations](https://github.com/bartlapp/bartl-keycloak/blob/main/README.md#prepare-the-recorded-chart-for-helm-operations) procedure in the matching version-bound README. This refreshes the declaration at `KC_CONNECTIONS` without reinstalling Keycloak. Return to this unchanged consumer shell only after preparation succeeds:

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

If the consumer's administrator files are not already supplied, retrieve the current credential from independent custody. For an unchanged initial administrator, its retained directory is `$KC_DIR/credentials/bootstrap`; after rotation or replacement, select the directory holding the authorized current administrator instead. Do not query or reset runtime Secrets to recover an obsolete bootstrap password:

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

Otherwise keep curl's default trust. This does not configure Paperless runtime trust; supply that separately under [custom client CA trust](#custom-client-ca-trust). Never disable TLS verification. Authenticate and inspect the provider's realms and declared client:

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

With `pass`, now run [Retain a supplied secret](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#retain-a-supplied-secret) with this `INPUT_ID` and unexported `INPUT_VALUE`; it compares an existing entry and refuses mismatches without mutating the provider. Then retrieve `INPUT="$INPUT_ID"` through shared retrieval into the recorded working file. Without `pass`, compare or publish the supplied bytes directly:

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

Independently retain the client secret. Configure intended users and, when selected for this profile, TOTP through native Keycloak administration; test fresh login and account linking, not matching-email assumptions. This preparation does not create a second provider installation.

### External backup inputs

Choose one repository source below: a direct compatible endpoint or an existing composed Restic provider. Both require a dedicated initialized HTTPS Restic repository. For fresh initialization it must contain no matching application history; existing history belongs in recovery with the retained Paperless key.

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

#### Select a composed Restic repository

Instead of the direct URL block, use a provider already operated through the version-bound README matching its recorded package version; see its [release records](https://github.com/bartlapp/bartl-restic/releases). Starting condition: no direct `backup.repository` override and an admitted dedicated repository. Read its current declaration file:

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

Keep this consumer shell open. In a separate direnv-hooked Bash terminal, run the printed `cd` command and wait for the next prompt to load the selected Restic deployment. Follow its [Prepare chart-backed operations](https://github.com/bartlapp/bartl-restic/blob/main/README.md#prepare-chart-backed-operations) procedure in the matching version-bound README. This refreshes the declaration at `RESTIC_CONNECTIONS` without reinstalling Restic. Return to this unchanged consumer shell only after preparation succeeds:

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

Declarations select the repository; they do not create it or prove its protection. Continue with the same credential handoff below.

#### Supply repository credentials

For Bartlized Restic, keep this consumer terminal at this checkpoint. In a separate terminal [resume the selected Restic deployment](https://github.com/bartlapp/bartl-restic/blob/main/README.md#resume-an-existing-deployment), then use [Connect an application](https://github.com/bartlapp/bartl-restic/blob/main/README.md#connect-an-application) in the README matching its recorded package version; its [release records](https://github.com/bartlapp/bartl-restic/releases) identify the artifacts. Select this consumer's `DEPLOYMENT` as `CONSUMER_DEPLOYMENT` and the selected repository as `REPOSITORY`. Return here after its scoped handoff; do not generate replacement credentials or run `restic init`. Equivalent external credentials also suffice.

Supply one directory at `$INSTALL_DIR/repository/` with `password` (the independent repository encryption key), `username`, `restPassword` and optional `ca.crt`. Use one repository-scoped append-only transport credential for both backup and recovery. With native rest-server `--private-repos --append-only`, the username must equal the repository name (`paperless` in the URL above); compatible external endpoints may supply their own repository-scoped username. Restore retained inputs for existing history; do not regenerate them. Destructive maintenance uses separate filesystem access held by the backup operator, never an application credential. The `backupReader`/`backupWriter` bindings name operations, not different permissions; their defaults reference the same Secret. Explicit `backup.readerSecret`/`backup.writerSecret` bindings remain supported. Create each distinct declared Secret from the same input directory:

```bash
yq -r '.credentials.bindings[strenv(INSTANCE)] |
  [.backupReader.secretName, .backupWriter.secretName] | unique | .[]' \
  "$INSTALL_DIR/paperless-connections.yaml" |
while IFS= read -r name; do
  kubectl --context "$KUBE_CONTEXT" -n "$NS" create secret generic "$name" \
    --from-file="$INSTALL_DIR/repository/"
done
```

Omission means no backup; explicit backup.enabled: false disables it. Default schedule is empty (manual only), timeZone UTC and drainSeconds 300. Set an agreed schedule in services.<instance>.backup.schedule before deployment. A drain budget is not a maximum outage guarantee. For existing composed backup.endpoint settings, preserve the matching resolved.backup.bindings entry; never combine endpoint and direct repository choices. The standalone URL path requires no resolved data.

## Prepare application credentials and configuration

For fresh initialization with `pass`, complete [Retain application inputs](#retain-application-inputs) and retrieve the verified independent Paperless key and database/bootstrap passwords. For recovery, retrieve retained inputs instead; never replace PAPERLESS_SECRET_KEY for a restored library. Only standalone operation without `pass` generates the new credentials directly into empty working files:

```bash
(
  set -o noclobber
  for key in secret-key database-password bootstrap-password; do
    openssl rand -hex 32 | tr -d '\n' > "$INSTALL_DIR/protected/$key"
  done
)
```

Both paths select the nonsecret bootstrap username:

```bash
(
  set -o noclobber
  printf admin > "$INSTALL_DIR/protected/bootstrap-user"
)
```

### Recover working inputs on a replacement

After selecting the replacement deployment, retarget this instance's retained application-input destinations before retrieval. This moves disposable working copies, not secret ownership: preserve encrypted entries and additional consumers. Do not retarget inputs still needed at an independently active destination. Standalone operators instead supply the same retained files under the target `protected/` directory.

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

Use this shared block after any required replacement retargeting, or directly for an existing deployment without retargeting. Run the shared [installation validator](https://github.com/bartlapp/bartl-app#validate-an-installation-record), then [Retrieve protected inputs](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#retrieve-protected-inputs) with this operation's required set, selecting each name as `INPUT` for its source/destination and retrieval blocks:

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

Missing required bindings block store-backed recovery. Matching target files are verified; mismatches stop recovery rather than being overwritten. Bootstrap credentials remain retained at their original binding, not delivered to restored state. Changing bootstrap files never changes an existing native administrator password; retain an authorized current credential after a native account-password change. Preserve the Paperless key unchanged for restored history. A database-password change requires coordinated native PostgreSQL role and client configuration changes; generating another bootstrap/database file does not rotate existing native state.

### Custom client CA trust

For optional private/staging issuer trust, retain a complete PEM root bundle at `$INSTALL_DIR/protected/client-ca/ca-bundle.pem` before rendering configuration. This selects the native Requests `REQUESTS_CA_BUNDLE` for OIDC discovery, token exchange and userinfo. It **replaces**, rather than extends, Requests' certifi roots: include every root these clients must trust, including public roots when needed. Without that file, configuration generation leaves ordinary runtime trust unchanged. Do not set verification-disabling options or modify workstation/system trust.

```bash
export CLIENT_CA_BUNDLE="${CLIENT_CA_BUNDLE:-/absolute/path/to/supplied/ca-bundle.pem}"
mkdir -p "$INSTALL_DIR/protected/client-ca"
cp "$CLIENT_CA_BUNDLE" "$INSTALL_DIR/protected/client-ca/ca-bundle.pem"
```

Configuration rendering creates the separate `clientCA` Secret and selects it through `REQUESTS_CA_BUNDLE=/configuration/ca-bundle.pem`. Missing/unreadable paths and invalid/untrusted bundles fail native HTTPS requests without disabling verification. This trust is separate from ingress TLS and Restic trust. Retain the file independently and restore it before rendering a recovery target's configuration. Use [Change client CA trust](#change-client-ca-trust) for an existing deployment.

### Render configuration

Starting condition: the selected chart and current declarations are available, together with the deployment's retained application key, database password and any OIDC/client-CA inputs. For an existing deployment, [prepare the chart-backed operation](#prepare-a-chart-backed-operation) first. This procedure creates or updates configuration only; it does not generate identity or bootstrap credentials. Render native configuration and add protected inputs without printing the result:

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

For fresh initialization with the default bootstrap binding, create its Secret. When rendering configuration for an existing or recovered deployment, stop at the end of [configuration rendering](#render-configuration); do not repeat this first-time step. If bootstrapSecret was deliberately disabled, skip this block and create the first administrator [after installation](#create-an-administrator-without-bootstrap):

```bash
BOOTSTRAP_SECRET=$(yq -er '.credentials.bindings[strenv(INSTANCE)].bootstrap.secretName' "$INSTALL_DIR/paperless-connections.yaml")
kubectl --context "$KUBE_CONTEXT" -n "$NS" create secret generic "$BOOTSTRAP_SECRET" \
  --from-file=PAPERLESS_ADMIN_USER="$INSTALL_DIR/protected/bootstrap-user" \
  --from-file=PAPERLESS_ADMIN_PASSWORD="$INSTALL_DIR/protected/bootstrap-password"
```

Keep protected files mode 0600, outside Git and independently available. The bootstrap account applies only to an empty installation, never restored state. Do not add controller-owned topology or custom-init/consume scripts to the configuration Secret. Reconstruction restores Paperless accounts, not the identity provider; retain that provider and client independently.

Protected custody follows scope: `protected/secret-key`, `protected/oidc-client-secret` and `repository/` identify the logical application and survive replacement. `protected/database-password`, bootstrap inputs and externally supplied `tls/` files serve the selected deployment; restore the required original inputs during recovery rather than running fresh generation. `protected/environment.json` is regenerated from those inputs. Keycloak administrator files are preparation-only, never application runtime credentials.

### Change client CA trust

Starting condition: a running deployment with no executing capture or failed transition. Load retained context and [prepare the chart-backed operation](#prepare-a-chart-backed-operation). Replace the retained `protected/client-ca/ca-bundle.pem` with the intended complete root bundle, or remove that selected file to return to native default trust. Repeat [configuration rendering](#render-configuration), then restart the application so native clients reload configuration:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout restart deployment/paperless
kubectl --context "$KUBE_CONTEXT" -n "$NS" rollout status deployment/paperless --timeout=10m
```

Verify a fresh OIDC browser login through discovery, token exchange and userinfo when OIDC is selected. Startup alone does not establish client trust. This changes neither ingress TLS nor Restic CA inputs.

## Install and verify

Create the application once with explicit target runtime intent, before installing its controller. Run this same creation block for a replacement after preparing its target inputs. A compatible existing v1alpha2 CRD may be reused; a v1alpha1 source requires a **new target cluster**, not CRD replacement or conversion. An occupied namespace/slot is not an empty target.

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

The defaults above select an enabled target with one application replica. Select `false` or `0` here only if intentionally preparing a stopped target; no later Helm apply may reset that decision. The following Ready wait applies to the enabled, one-replica path. For an initially stopped target, inspect Stopped instead and use the ordinary start interface when ready. When sharing a cluster, verify the existing CRD schema against the selected archive and every installed controller before creation; an API name alone does not prove compatibility.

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

Require current-generation Ready and status.version matching the intended native version. Helm only waits for controller infrastructure. Startup observes owned state; absence selects the latest complete matching point, native database/file restore and supported migration. Lookup/integrity/identity failures never mean empty state. Existing-state restart needs no backup access.

### Create an administrator without bootstrap

Only for a freshly initialized library where `bootstrapSecret` was deliberately disabled and no administrator exists, run Paperless's native interactive command after Ready:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec -it deployment/paperless -c paperless -- \
  uv run --no-project python manage.py createsuperuser
```

Retain the selected administrator credentials through the installation's protected channel. This is not a recovery/reset step; restored accounts already exist.

### Verify useful behavior

Starting condition: `PAPERLESS_URL` names the real HTTPS endpoint and an existing administrator login is available through the installation's protected channel. [Verify runtime state](#verify-runtime-state) derives the endpoint from `.spec.ingress.host` without rendering declarations or fetching runtime Secrets.

First check Paperless's native **System Status** with the existing administrator account. Require database, Redis and Celery status `OK` before starting document acceptance. The authenticated native `GET /api/status/` exposes these as `database.status`, `tasks.redis_status` and `tasks.celery_status`; the same check is available in the application UI. Workload rollout and the package's gate/HTTP Ready condition alone do not establish dependency connectivity. If native health does not settle after the operation, retain its errors and diagnose them; do not restart companion components or repeat writes to conceal failure.

Through real HTTPS, verify the installation's agreed useful behavior: local login or the selected OIDC login, document intake/processing, search and original download. Check the grants and workflows actually used by this installation. Verify fresh provider MFA where selected. [OIDC, MFA and token recovery](#oidc-mfa-and-token-recovery) lists the native reader permissions. The full synthetic-library matrix belongs to [package qualification](#maintainer-procedures-and-evidence), not every installation or restart.

### Authenticate for a Keycloak secret read

Use this read-only handoff for a later secret rotation, not the realm/client creation blocks. In the retained consumer context, select the recorded Keycloak deployment. Supply the authorized current administrator files at `$INSTALL_DIR/protected/keycloak-admin/{username,password}` as in [Compose with an existing Keycloak](#compose-with-an-existing-keycloak), with the same validating curl trust. The retained provider declaration must be current; refresh a missing/outdated declaration through the provider's [recorded-chart preparation](https://github.com/bartlapp/bartl-keycloak/blob/main/README.md#prepare-the-recorded-chart-for-helm-operations), not provider reinstallation.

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

Keep the same provider, issuer and client ID. Coordinate the authorized native provider rotation and login interruption; changing the identity binding is not secret rotation. No capture or native transition may be executing. In the [retained deployment context](#load-retained-context), store-backed operators select `INPUT_KEY=oidc-client-secret` with [Retain application inputs](#retain-application-inputs), stopping after the selection block. Select a new encrypted entry, retaining the former entry for coordinated rollback:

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

Run shared binding validation. Supply the actual new provider value in unexported `INPUT_VALUE`: for composed Keycloak follow [Authenticate for a Keycloak secret read](#authenticate-for-a-keycloak-secret-read) and its GET-only extraction handoff; for another provider, unset `INPUT_VALUE` before assigning its native secret-read result. Then run [Retain a supplied secret](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-access.md#retain-a-supplied-secret). Retain the old working file until encrypted readback succeeds. Then remove only that disposable OIDC working file and retrieve `INPUT="$INPUT_ID"` to the recorded destination; recovery retargets that destination when replacing a deployment. Remove `CLIENT_WORK` after successful retrieval when the Keycloak handoff created it. Standalone operators supply and independently retain the actual new provider secret at the same working path.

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

Load retained context for every operation below. Status inspection and native restart need no chart preparation; capture and publication retry also require the complete capture and repository access stated below. These operations neither download a chart nor render declarations or recreate credentials.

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

Starting condition: retained context loaded. If the chart is absent, first [reacquire the recorded chart](#reacquire-the-recorded-chart). Use this preparation only when the operation consumes connection declarations; for a Helm-only operation, reacquire the chart without rendering them. Restore protected files only when the selected operation needs them. This block creates no cluster resources or credentials:

```bash
helm template "$RELEASE" "$CHART" -n "$NS" -f "$VALUES" \
  --set-string deployment="$DEPLOYMENT" --set-string renderMode=connections \
  --show-only templates/connections.yaml > "$INSTALL_DIR/paperless-connections.yaml"
PAPERLESS_URL=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.url' "$INSTALL_DIR/paperless-connections.yaml")
PAPERLESS_HOST=$(yq -er '.services[strenv(INSTANCE)].endpoints.https.hostname' "$INSTALL_DIR/paperless-connections.yaml")
```

When configuration work needs missing application working files, do not retarget the existing deployment. Run the shared [validation and required-input retrieval](#validate-and-retrieve-required-inputs), then return here. Standalone operators supply the same retained files under the existing `protected/` directory. Read current encrypted entries from their retained bindings; do not generate identity, reset bootstrap credentials or fetch runtime Secrets.

## Capture, publication and retry

Load [retained context](#load-retained-context) only; no chart preparation is needed. A new capture requires an existing running application, backup configured and sufficient staging. Retrying publication requires a retained complete capture and working repository access, not running writers: leave runtime intent unchanged, including an intentional stop. New capture and publication retry use the submission and observation below. Ordinary capture resumes services before publication when run intent permits it; upload and verification do not intentionally extend the capture pause. For a final point followed by ordinary stop, use the atomic request in [Final capture and source stop](#final-capture-and-source-stop).

The supported single-worker/RWO profile deliberately stops the HTTP service and native writers for a consistent capture: login, search and downloads are unavailable as well as intake. Captures are manual by default; enabling a schedule causes the same interruption. `backup.drainSeconds` (default 300) bounds draining, not total HTTP unavailability; native checks, database/file capture and resumption also take time. No fixed outage duration is guaranteed.

### Submit an ordinary capture

```bash
REQUEST="manual-$(openssl rand -hex 8)"
kubectl --context "$KUBE_CONTEXT" -n "$NS" annotate paperlessapplication/paperless \
  "paperless.bartl.sh/backup-request=$REQUEST" --overwrite
```

Follow [Observe a backup request](#observe-a-backup-request).

### Observe a backup request

Starting condition: `REQUEST` is the unique identity submitted by an ordinary or final capture. The matching terminal observation is written to `backup-status.json`; an earlier `backup-result.json` is preserved until this request reaches Published with a valid snapshot ID.

```bash
if ! kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless \
  --for="jsonpath={.status.backup.request}=$REQUEST" --timeout=10m; then
  printf 'Request %s was not observed; inspect the application and annotation before retrying.\n' "$REQUEST" >&2
  exit 1
fi
# jq stops after the first match; accept kubectl's resulting SIGPIPE (141) only when jq succeeds.
set +e
kubectl --context "$KUBE_CONTEXT" --request-timeout=6h -n "$NS" get paperlessapplication/paperless \
  --watch --output-watch-events -o json |
  jq -e -n --arg request "$REQUEST" '
    first(inputs |
      select(.object.status.backup.request == $request and
        (.object.status.backup.phase == "Published" or .object.status.backup.phase == "Failed"))
      | .object) // error("No terminal observation for request \($request)")' \
    > "$INSTALL_DIR/backup-status.next.json"
watch_status=("${PIPESTATUS[@]}")
set -e
if (( watch_status[1] != 0 || (watch_status[0] != 0 && watch_status[0] != 141) )); then
  printf 'Request %s did not produce a usable terminal observation; inspect the application and actual Jobs/Pods before retrying.\n' "$REQUEST" >&2
  exit 1
fi
mv "$INSTALL_DIR/backup-status.next.json" "$INSTALL_DIR/backup-status.json"
if jq -e --arg request "$REQUEST" '.status.backup |
  .request == $request and .phase == "Failed"' \
  "$INSTALL_DIR/backup-status.json" >/dev/null; then
  jq -r '.status.backup.error // "Backup request failed"' \
    "$INSTALL_DIR/backup-status.json" >&2
  exit 1
fi
jq -e --arg request "$REQUEST" '.status.backup |
  .request == $request and .phase == "Published" and
  (.snapshotID | test("^[a-f0-9]{64}$"))' \
  "$INSTALL_DIR/backup-status.json" >/dev/null
cp "$INSTALL_DIR/backup-status.json" "$INSTALL_DIR/backup-result.json"
```

Require this request's Published result; inspect captureOperation, capturedAt, resumed, repositoryID, full snapshotID and publishedAt. The observer checks request identity before writing `backup-result.json`; do not replace it with a later `get`. BackupFailed is separate from application Ready. Publication restores and byte-checks a candidate before publishing the complete-tag point. The capture boundary is settled work: no active/reserved/scheduled tasks and empty queues, not interrupted-ingestion replay.

Publication retry is allowed only for a complete verified capture, including a complete capture whose later resumption or publication failed; an incomplete or uncertain capture is not publishable. Correct the owning [backup inputs](#external-backup-inputs) or [application credentials](#prepare-application-credentials-and-configuration), inspect staging with `kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc,pods`, and issue a new request; it retries that complete capture, not newer work. After success, request another capture for later work.

If writers were quiesced and native checks reconfirm an intact source after the read-only snapshot failed, ordinary run/stop remains usable and a new request may retry capture. Unresolved work, unconfirmed source integrity and incomplete native data transitions remain isolated; never purge queues or manually clear markers. Native Jobs have six-hour outer deadlines and detached capture a one-hour bound. The observer retains the six-hour wait limit; expiry requires inspection of the same request and actual resources, not an automatic retry.

Monitor staging, overdue/failed requests, capture age and required independent replication. Do not prune an active/retry capture or the last usable point. Old capture cleanup needs verified publication/protection and the customer's retention authorization.

## Verify runtime state

Starting condition: the application resource exists. This procedure only observes and verifies; it does not patch runtime intent. Read actual intent rather than inferring observed state from a request. A one-replica running check requires the real HTTPS route represented by `.spec.ingress.host`.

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

Confirm the edited field, then follow [Verify runtime state](#verify-runtime-state). Client-side Helm updates patch static changes and removals against the previous release manifest, preserving runtime fields omitted from both. They do not repair unchanged out-of-band edits; restore supported direct edits explicitly before conflicting configuration changes. Do not change package/native image selection in place.

Use [Recovery and replacement upgrade](#recovery-and-replacement-upgrade) for recovery, replacement and version transitions. Configuration changes do not repair failed state.

## Stop, start and restart

Load [retained context](#load-retained-context) only. None of these operations downloads a chart, renders connections or edits installation values.

### Stop

Whole-application stop withdraws access, finishes an explicitly requested or already admitted capture/publication without resuming writers, then stops dedicated PostgreSQL and Redis. It retains data, credentials and the selected replica count; the controller stays available. With no pending backup, stop proceeds directly. A backup failure remains visible and does not become a successful recovery point. Stop never starts a stopped application merely to satisfy a backup request.

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" patch paperlessapplication/paperless \
  --type=merge -p '{"spec":{"running":false}}'
```

Follow [Verify runtime state](#verify-runtime-state), including its termination and timeout checks. Shared/external OIDC and backup services are outside this stop boundary. Interrupted native mutations remain failed across start and controller restart; preserve diagnostics and use [Recovery and replacement upgrade](#recovery-and-replacement-upgrade) to reconstruct an independent target.

An already completed, bound lifecycle result is not an interrupted data transition. Stop retains that result before removing its Job; a later ordinary start consumes it through normal validation. Stop does not advance to another native step or start writers merely because completion arrived.

### Start

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" patch paperlessapplication/paperless \
  --type=merge -p '{"spec":{"running":true}}'
```

Follow [Verify runtime state](#verify-runtime-state). Start preserves the selected replica count.

### Scale the application component

The supported single-worker/RWO profile permits zero or one application replica. Zero stops the application container and its consumer, scheduler and worker, not its database/broker. Capture requires the application to be running so it can settle work through native controls.

Select exactly one replica count:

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

Unavailable observation blocks dependent management work but does not revoke established execution. Ready becomes unconfirmed rather than certifying unapplied configuration. Stop remains unconfirmed until termination is observed. Invalid backup scheduling is reported separately without stopping healthy application execution; failed publication retains its capture and is not application failure.

## Recovery and replacement upgrade

Use this ordered sequence for same-release recovery or the supported 3.3.0 → 3.3.1 replacement. Supply an independent target cluster/namespace, four empty claims, retained Paperless key/client inputs, a usable repository and an authorized recovery point. Source and target share VALUES and logical instance, not storage or deployment intent.

The Base profile uses the administrator-only Traefik review route below, while the package's ordinary ingress remains disabled. Supply a reviewer IPv4/CIDR distinguishable from ordinary clients; shared NAT/proxy addresses are unsuitable. Keep production outbound effects isolated and exclude direct-service or alternate-route bypass. Other environments must supply equivalent verified isolation.

Apply the contract's [responsibility boundaries](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#responsibility-boundaries) and [operator-owned service activation](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#service-authority-and-promotion), including source-loss recovery and returning-source handling. The target reconstructs without discovering, contacting or retiring the source; source exclusion is not established by target Ready.

For a new replacement target, resolve latest stable once before interrupting a reachable source, check its supported source-data versions and retain that target for the whole operation. For a lost source, use independently retained installation context without calling its API:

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

Keep the source installed until the target is accepted. Submit final capture and ordinary stop in one API update so writers cannot resume between them.

For a reachable source, load its retained context and [prepare the chart-backed operation](#prepare-a-chart-backed-operation), then withdraw all intake paths and prevent concurrent publication/configuration changes. Keep its writer execution running for final capture. Disable public ingress and schedules, then capture:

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

First settle any existing capture/publication, including publication retry of an older retained point, through the ordinary backup procedure while the source remains running. Then submit the final backup request and stop intent together. Capture runs only in the already-existing application execution, keeps native writers closed after the consistent point and publishes it before the ordinary stop completes. The request must not be split into two API calls: an ordinary capture could otherwise resume writers before stop is requested.

If acknowledgement is lost, inspect the live request, capture boundary and phase before doing anything else. Keep the same request identity while observing its result. Do not start the source or submit a different capture merely because a client wait timed out.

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

Require this completed point and any required secondary protection. A publication failure retains the point and leaves ordinary stop intent intact. A new ordinary backup request can retry its publication while stopped; it must not start application writers. Failed or uncertain capture is not a usable point and remains visible. A completed backup does not create a separate startup lock.

Wait for the already requested ordinary stop, retaining the controller and application resource:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" wait paperlessapplication/paperless --for=condition=Stopped --timeout=30m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json | \
  jq -e '.metadata.generation as $g | .status.observedGeneration == $g and
    any(.status.conditions[]; .type == "Stopped" and .status == "True" and .observedGeneration == $g)'
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pods,jobs,deployments,replicasets
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc -o json > "$SOURCE_DIR/source-pvc.json"
```

Require no source application, database, broker or native-Job Pods, including terminating Pods. Ordinary stopped intent survives controller/component restart. Direct and stale-address requests must fail before target activation. For an unavailable source, enforce withdrawal independently before activation; DNS or unreachability is insufficient.

For a lost source, select `SOURCE_DEPLOYMENT` and the independently recovered `SOURCE_DIR` without contacting it. Retain the original `backup.schedule` in `"$SOURCE_DIR/backup-schedule-before-operation"`; do not overwrite an existing interrupted operation's saved value with the temporarily empty schedule.

Select the authorized full snapshot ID from the final source capture:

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

For secondary recovery, select its verified destination snapshot ID and repository bindings, not the primary snapshot ID. Target preparation below retains this selection at `operations.recovery.points.<instance>.selected`, bound to the target deployment as its reconstruction input. Keep receipts until that binding and the snapshot are independently retained. This is not a retirement or acceptance record. Keep source exclusion enforced independently; no backup or source unreachability proves it.

### Abandon a switch before production activation

First establish that the target has not accepted production work or caused production effects and cannot do so while the source resumes. Stop any prepared target and confirm termination. If production effects may have occurred, keep the source stopped and reconcile authority and data before deciding how to recover. The package does not inspect another installation.

If a target was prepared, remove its operator-owned review route in the target-administration terminal after confirming its stop:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" delete ingress/paperless-review --ignore-not-found --wait=true
kubectl --context "$KUBE_CONTEXT" -n "$NS" delete middleware/paperless-review --ignore-not-found
```

Return to the original source-administration terminal and [load the source's retained context](#load-retained-context), not the replacement deployment. With the store-backed installation, first run only the retargeting block at [Recover working inputs on a replacement](#recover-working-inputs-on-a-replacement) in this source context. It restores source destinations while preserving encrypted entries, owners and consumers. Then [prepare the source's chart-backed operation](#prepare-a-chart-backed-operation), run the recovery section's validator and required-set retrieval blocks, and require source working files to match retained custody before rotation or resumption. Do not generate or reset credentials. Standalone operators preserve the source's independently retained existing inputs. Start the intact source:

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

Choose a fresh deployment/namespace and existing compatible target cluster. Preserve logical identity and static service settings. The selected destination package determines the native target and performs every required restore/migration step. Never copy source runtime intent, CR status, ownership annotations or controller operation records. Blue/green namespaces may coexist only with compatible cluster-wide APIs; an incompatible API requires an independent target cluster.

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

Wait for the next prompt. Keep `SOURCE_DIR` and the retained backup schedule through acceptance; source and target retain distinct context and operation intent.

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

The protected copy supplies the original Paperless key, database password and OIDC client secret, not source-local database/media or ownership annotations. For a surviving secondary, select its URL in backup.repository (or refresh the existing composed binding) and supply its repository-scoped append-only transport credential, retained encryption key and optional CA in target `repository/`, as described in [Supply repository credentials](#supply-repository-credentials). Preserve its destination snapshot identity rather than assuming primary IDs. For an unchanged surviving repository, restore the retained original repository files. Both operation bindings share one Secret by default; explicit bindings remain supported.

Refresh declarations after the selected destination, prepare scoped Secrets and render target configuration:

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

Run [Render configuration](#render-configuration) in this target's selected context using its prepared declarations and retained protected inputs. Continue below after that procedure; do not run its following first-time bootstrap step.

Do not create a new bootstrap identity for restored state. Run [Prepare the TLS Secret](#prepare-the-tls-secret) in this target's context before installation, retaining the installation's certificate-provider and CA choices, including isolated staging trust where selected. Certificate preparation uses the declared hostname/TLS binding while ingress remains disabled.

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

The source is write-withdrawn and stopped, or independently prevented from serving and causing production effects. Run the one-time application-creation block in [Install and verify](#install-and-verify) using this target's context and explicit new runtime intent; then install with target routing still disabled:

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

Inspect status.operation/status.operations and native Job results. Require the authorized repository/full snapshot, expected native version and independent PVC UIDs/backing volumes. Ready with an empty initialization is not recovery of expected history. Failure stays isolated; preserve diagnostics and use another independent empty target, never clear markers or replay an ambiguous restore.

The target ingress must preserve real client addresses for the review allowlist. Base establishes this during provisioning; the administrator of an equivalent supplied cluster provides that behavior.

Confirm source withdrawal and no ordinary route for this hostname. Create a separate, operator-owned review Ingress and namespace-local allowlist. Do not edit the controller-owned `paperless` Ingress; it must remain absent. The offline lookup below obtains TLS/class settings without enabling a route:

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

Continue on the reviewer client whose address is allowed above; it may differ from the cluster-administration shell. Carry the printed `PAPERLESS_URL` and the selected client CA trust to that client. It needs no cluster or provider credentials for this HTTPS check.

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

Have the target administrator compare that address with the observed target ingress. The reviewer's resolver can still cache the predecessor independently of public or cluster DNS; allow the old TTL to expire before retrying the unchanged URL and CA trust. If the address is already correct, the administrator checks the target route and certificate. A default self-signed ingress certificate is not an additional trust root.

Require trusted HTTPS from the reviewer address and HTTP 403 from an independent ordinary source, including a request with a forged `X-Forwarded-For` header naming the reviewer. With no `ipStrategy` configured, the allowlist uses the connection source address. Verify the deployed Middleware and other hostname routes if this fails; do not broaden the allowlist. Ordinary ingress and schedules stay disabled throughout review.

From the allowed address, verify the selected point's expected documents, metadata, grants and the installation's agreed search/workflow behavior. Verify fresh local or selected OIDC login and retained API credentials; [token recovery](#oidc-mfa-and-token-recovery) is available if a consumer needs its existing credential delivered again. Complete the [records review](#records-after-restore) before affected use resumes. Ingest a permitted test document and verify processing/search/download. Review work must remain isolated from production effects; acceptance work does not authorize concurrent production.

Return to the original target-administration terminal, with the target deployment's retained context still selected. Run [Capture, publication and retry](#capture-publication-and-retry) there to publish the new work; keep this administration terminal for the subsequent activation commands. The reviewer client needs no Kubernetes credentials.

Require the new point to include the test work. Verify that configured native effects cannot cause unapproved production work. Compare the reconstruction, storage and subsequent backup using the retained results:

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

Keep the selected point, canonical deployment/package/cluster bindings and protected-input references independently available. The selected point remains the source point, not the target's subsequent backup. Native output files are disposable comparison inputs; do not retain application/PVC identity ledgers, acceptance flags or elapsed-time measurements in the installation record.

Only after acceptance, records approval and independently confirmed source exclusion, restore approved production dependencies and replace the review route with ordinary access. Keep the canonical target bindings and selected recovery input in the installation record. Keep source stop intent unchanged. If target writes/effects occurred, do not automatically reactivate the old source.

Delete the operator-owned review route first, then enable the ordinary route and restore the retained schedule. An originally empty schedule remains manual-only:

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

If activation is interrupted or its acknowledgement is lost, observe both route objects and the selected deployment before retrying. Confirm that source withdrawal remains enforced. Only the target may serve: the review route alone permits review, the ordinary target ingress permits production, and neither means an outage. Do not infer the active generation from DNS or an earlier command exit. Inspect the target's current application, PVC bindings and a useful document request at the production address. If it may have accepted production work or caused production effects, do not cancel source withdrawal.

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

Use the canonical deployment, cluster, package, claim and Secret bindings and actual native API to establish current state. Confirm selected reconstruction point, native operation outcomes, storage ownership, source exclusion and actual allowed/denied HTTPS behavior. If native history cannot establish the selected reconstruction or current authority, stop and resolve it rather than inventing a missing receipt or trusting DNS.

If ordinary access is already active, verify useful HTTPS access, native System Status and the backup schedule without replaying reconstruction or activation. If it is restricted, resume activation only after the required native, useful-behavior and records checks and independent source exclusion. Never recreate the target or retire the source again merely because a local acknowledgement was lost. Keep the source retired if either deployment may have accepted production work; ambiguous authority blocks mutation.

After accepted production activation, retain source diagnostics and the final point, then load the source context and follow [Remove the release](#remove-the-release). This is final disposal, not a prerequisite for target preparation or a cancellation mechanism. Retain or dispose of source PVCs and protected inputs only under the installation's data-retention decision.

## Remove the release

Load retained context, retain needed diagnostics and complete [whole-application stop](#stop). Confirm all dedicated execution has ended and the required recovery point and credentials survive removal. Finalize while the controller remains alive:

For permanent retirement, capture the installed placement's cleanup inputs **before** deleting its application, even when no local `paperless-connections.yaml` exists. Do not render shared settings that may already describe a replacement:

```bash
REMOVAL_APPLICATION=$(kubectl --context "$KUBE_CONTEXT" -n "$NS" get paperlessapplication/paperless -o json)
PAPERLESS_HOST=$(printf '%s' "$REMOVAL_APPLICATION" | jq -er '.spec.ingress.host | strings | select(length > 0)')
TLS_SECRET=$(printf '%s' "$REMOVAL_APPLICATION" | jq -er '.spec.ingress.tlsSecret | strings | select(length > 0)')
export TLS_HOST="$PAPERLESS_HOST"
export DNS_HOST="$PAPERLESS_HOST"
export KUBE_CONTEXT NS TLS_SECRET
```

Keep these inputs through finalization and cleanup. For an already absent/unavailable source, use independently retained verified hostname/TLS bindings and inspect the exact provider assignments through Base's cleanup owners instead. Stop if identity or ownership is uncertain; do not restart the source, guess from current DNS or reconstruct bindings from replacement settings. Unavailable source access does not authorize the live uninstall below.

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" delete paperlessapplication/paperless --wait=true --timeout=10m
helm uninstall "$RELEASE" --kube-context "$KUBE_CONTEXT" -n "$NS" --cascade=foreground --wait --timeout=5m
kubectl --context "$KUBE_CONTEXT" -n "$NS" get pvc,secrets
```

Finalization removes owned execution and access, but retains claims, data, Secrets and the original claim-owner annotations. A new application cannot acquire those retired claims; reconstruct on independent storage. Do not clear ownership bindings, bypass finalizers or delete the controller/namespace first. A timeout is not authorization to force deletion.

Recovery after removal uses an independent target and a supported backup, not adoption of old management resources or manual marker removal. Namespace/PVC deletion needs a separate data-disposition decision. Infrastructure and owned DNS cleanup are separate; never delete shared CRDs, external services or backup history as application cleanup.

For permanent retirement, use the installed-placement inputs captured before uninstall above, or independently retained verified bindings for an already absent source. Missing inputs block namespace/cluster disposal.

Follow Base's [application certificate removal](https://github.com/bartlapp/base-k3s/blob/main/docs/k3s.md#remove-application-certificate), keeping issuer/controller/webhook/keys available through challenge cleanup. Then follow [Remove unused service DNS assignments](https://github.com/bartlapp/base-k3s/blob/main/README.md#remove-unused-service-dns-assignments) for `PAPERLESS_HOST`. Retain certificates and names used by a replacement; remove only inspected exclusively owned DNS values and verify provider plus authoritative/public absence.

Keep the service's protected-input records and encrypted entries for retained history or a replacement. Before separately authorized deletion of a service/deployment record, inspect its protected-input owners and consumers: retain referenced owners or deliberately remove only obsolete inventory references as part of that retirement, preserving encrypted entries and references still needed elsewhere. Run the shared installation validator afterward; dangling owners/consumers block completion.

## OIDC, MFA and token recovery

Use the package configuration rendering and provider preparation above; do not hand-author allauth JSON. Verify an actual fresh browser login, not only an existing session; when provider TOTP is selected for this profile, require it for the intended users and verify it during that login. Paperless retains its own users, groups and object permissions. Deliberately link an existing account through its native profile; do not assume matching email establishes identity. First-login provisioning and permission assignment are native administration, not package startup tests.

A read-only browser group needs `view_document`, `view_uisettings`, `add_uisettings`, `change_uisettings` and `view_savedview`, in addition to its document object grants. Native metadata views may also need `view_tag`, `view_correspondent`, `view_documenttype` and `view_storagepath`. UI-settings permissions do not grant document modification or user administration.

Complete database restore retains DRF API tokens and Django sessions at the selected point. Token reacquisition is not a restore prerequisite. Native session expiry and the independently retained Paperless key still apply. A token revoked or rotated after that point may become valid again after recovery; reconcile subsequent security changes before production access. If a local password account needs its existing token delivered again, use `POST /api/token/`; Paperless-local MFA, when enabled, additionally requires its native `code`. For an SSO-only user, an authorized operator can use the native management command:

```sh
# Treat stdout as a secret; do not put it in general logs.
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec deployment/paperless -c paperless -- \
  uv run --no-project python manage.py drf_create_token USERNAME
```

Omit `--reset`/`-r`: default `get_or_create` returns an existing token without rotation. This does not set a local password or elevate the user's permissions. Deliver the token through the installation's protected credential channel; the authenticated user's `GET /api/profile/` also exposes that user's existing token. The profile's `generate_auth_token` endpoint deliberately rotates tokens and is not this recovery procedure. MFA protects interactive identity login, not every use of a bearer API token. Token issuance, account probes and records review are never ordinary startup dependencies.

## State boundary

The consistent point is one native PostgreSQL custom-format dump plus owned application files, format-2 inventory, hashes, logical identity and source version, published under one complete Restic snapshot. Database and files are captured while all native writers remain stopped: capture closes intake, stops scheduler/consumer, settles worker queues, ends writer descendants and waits for database sessions. A complete dump alone is not a consistent application point. Residual pending/started intake or scratch inputs prevent successful capture; queues are never purged to manufacture success.

| Mutable state                                                                                                                                                                                    | Capture and reconstruction boundary                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PostgreSQL metadata, document versions/relationships, users/passwords/groups/grants, workflow definitions and execution history, task outcomes, settings, social identity and MFA authenticators | Native `pg_dump`/`pg_restore`, then automatic native migrations. All application tables and native timestamp precision are retained. Audit history includes what the source actually recorded; capture does not create missing history.                                                                                                                                              |
| Originals, version files, archive renditions, thumbnails and share-link bundles                                                                                                                  | Owned media copied under the same stopped-writer boundary; inventory sizes and SHA-256 hashes verified before reconstruction.                                                                                                                                                                                                                                                        |
| Consume directory, API/browser scratch inputs and Redis queued/unacknowledged work                                                                                                               | Pending inputs persist on owned storage. `PAPERLESS_SCRATCH_DIR` selects `/usr/src/paperless/data/scratch`; native initialization sets permissions and native processing cleans completed inputs. Capture requires settled work and refuses unresolved inputs. A successful point contains completed work; reconstruction uses empty target Redis, not replay of predecessor queues. |
| Search index and derived classifier data                                                                                                                                                         | Owned data retained; native migration/reindex completes before target admission. A 3.3.0 point is restored with its matching runtime, then the 3.3.1 native schema 3 → 4 reindex runs automatically.                                                                                                                                                                                 |
| DRF API tokens and Django browser sessions                                                                                                                                                       | Retained in the database, subject to native expiry and the original Paperless key. Later revocations, rotations, logout and permission changes require recovery review.                                                                                                                                                                                                              |
| Paperless secret key, configuration, TLS, selected OIDC inputs, backup credentials/encryption key                                                                                                | Independently retained inputs, not available solely inside the encrypted point. External services retain their own authority.                                                                                                                                                                                                                                                        |
| Capture staging and local binding/transition records                                                                                                                                             | Target-local coordination and publication retry, excluded from reconstructed application state. The package's `bartl_binding` table is excluded from the dump; the target creates its own database/file binding. Replacement never copies predecessor operation records, runtime intent or Kubernetes ownership.                                                                     |

Shared databases/brokers and optional DB read caching are outside the supported profile.

## Source retention

Confirm completed ingestion and a readable original. Keep its source until a capture containing it has been published, verified and protected against the failure declared in the retained installation inputs. If that protection requires a secondary, primary publication alone is insufficient; use the backup service's result to establish protection. Paper, email or a device suffices if it survives that failure; otherwise retain a durable holding copy, not a new intake service or receipt ledger.

The result identifies installation, capture boundary, publication/verification completion, exact Restic point and outcome. Publication after upload does not prove inclusion if capture began earlier; check native inventory and original checksums when uncertain. Unsettled ingestion is not covered. Then perform only permitted source-copy cleanup; backup success never authorizes destruction of legally required originals.

After recovery, compare retained sources with the restored library before re-ingesting missing documents. Do not blindly replay or merge records solely because their bytes match.

## Records after restore

A recovery point reflects records and security state at capture, not later deletion, hold, restriction, token revocation or identity changes. Its restored audit history cannot supply missing later changes. After technical recovery in isolation, the responsible person checks independently surviving approvals, disposal records, correspondence or newer evidence and applies corrections through native administration before affected use resumes. This is a records-policy review, not a second technical startup authorization; it applies neither to ordinary restart nor nightly capture.

Where evidence is insufficient, keep affected access/processing closed and resolve the exception with the installation's named records owner. Review cannot reconstruct missing information. Use the independently surviving decision evidence and follow the record-ownership rules in the [installation contract](https://github.com/bartlapp/bartl-app/blob/main/docs/installation-contract.md#authoritative-records-and-scope); retain the review result and unresolved restrictions in their responsible records, with protected evidence referenced as appropriate. Existing approvals, disposal records and correspondence may suffice; a new decision file is justified only by a demonstrated gap.

## Configuration reference and qualification

The selected archive ships the service interface and static defaults. Inputs under `services.<instance>` include hostname, claims.{storage,database,broker,staging}, configurationSecret, bootstrapSecret, identityProvider or oidc.issuer, optional OIDC clientId/providerId/name, ingress enabled/className/tlsSecret and backup repository or endpoint, enabled, readerSecret/writerSecret, schedule/timeZone/drainSeconds. Unknown selected-service fields fail, including the obsolete `tls` object. `running`, `replicas` and native-version overrides are rejected; the selected package determines native code and supported transitions.

Connection rendering exposes HTTPS, OIDC/backup requests, credential bindings and storage claims. The HTTPS hostname and TLS Secret binding remain available when ingress is disabled, so certificate preparation does not enable access. Configuration rendering exposes the configuration Secret environment. Protected values are added locally, never to VALUES. Refresh derived bindings after inputs change. Deployment selection validates namespace, Helm release and package version; its sole operational override is static `ingressEnabled`. Runtime intent has no installation-values copy.

The [release records](https://github.com/bartlapp/bartl-paperless/releases) own exact-artifact qualification, version-specific evidence reuse and consequential limits. Use the record matching the selected package. Standalone package operation is separate from additional coordinated multi-application qualification.

## Maintainer procedures and evidence

The README owns operating recipes. Run offline regressions with:

```bash
go test ./...
uv run --no-project --with requests==2.33.0 --with cryptography==50.0.0 python -m unittest discover -s tests -v
node tests/chart.mjs
```

The client-CA regression uses an ephemeral local HTTPS server to check native Requests GET/POST, unchanged default rejection, hostname enforcement and missing/invalid bundles. Its dependency pins match the supported 3.3.1 upstream lock. It does not qualify a running OIDC service; repeat fresh OIDC login against the selected complete bundle using the exact candidate controller/runtime artifacts.

Qualify exact artifacts through every applicable [contract case](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#supported-configuration-and-catalogue-evidence): both initialization branches, restart without backup access, durable intent under static changes/controller restart, independent component restart, whole stop, consistent capture, source-independent reconstruction, new work and reconstruction of its next point, native search-schema transition, observation/lookup/integrity/native failures, publication retry, conflicting/stale work, persistent interrupted-transition isolation, independent-target retry and foreign-state protection. Verify original/version/rendition bytes, metadata, grants, workflows and search, not merely Ready or login. Qualify selected OIDC/MFA where used; local authentication needs no Keycloak.

Operator cutover, returning-source handling and interrupted production activation follow the contract's [service-authority boundary](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#service-authority-and-promotion); they are not blanket package-acceptance cases. Package qualification still exercises its own stop, status, failure and retry behavior above.

For the workflow-history regression, ingest a synthetic document titled `Synthetic workflow history`. From the package checkout run preparation against the source, then capture and reconstruct through the package. Run verification against the reconstructed target without changing its workflow history:

```bash
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec -i deployment/paperless -- \
  env WORKFLOW_CHECK=prepare uv run --no-project python manage.py shell < tests/workflow-history.py
# After package reconstruction, select the target's retained context.
kubectl --context "$KUBE_CONTEXT" -n "$NS" exec -i deployment/paperless -- \
  env WORKFLOW_CHECK=verify uv run --no-project python manage.py shell < tests/workflow-history.py
```

For pending uploads, occupy the native worker with known bounded work, accept additional API/browser inputs and retain each returned task ID and original file. Supply `url`, `tokenFile` and `uploads` in a protected JSON file; each upload identifies `task`, `originalFile`, synthetic `title`, expected `owner` and `tags`. Establish that these tasks are pending before interruption, then verify task success, original bytes and metadata after each independent application restart, scale-to-zero cycle and whole stop/start:

```bash
node tests/pending-uploads.mjs pending /protected/pending-inputs.json
# Perform the selected native lifecycle operation.
node tests/pending-uploads.mjs verify /protected/pending-inputs.json
```

Use the supplied CA bundle through `NODE_EXTRA_CA_CERTS` when needed. The verifier waits up to 3,900 seconds by default, allowing native Redis redelivery after an interrupted worker; it neither shortens native visibility timeouts nor republishes tasks. Retain task, broker and scratch diagnostics when work is interrupted. Also initiate capture during known active/pending ingestion: require either completed consistent work or visible refusal with inputs retained. Verify atomic backup plus ordinary stop, no post-capture writer resumption, publication retry without starting the source, stop persistence across controller restart, ordinary explicit start and a new usable point after resumed work.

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

Only synthetic documents with titles beginning `Synthetic ` are allowed. Inputs contain `url`, `tokensFile` (admin/reader/denied test-role tokens), `expectedFile`, `fixturesDir`, `files` (route/file with optional actor/deniedActors), `searches` (query/ids with optional actor) and `readOnlyDocument`. Include required versions/renditions. Baseline precedes capture; verify follows each transition with recovered credentials. Keep inputs, tokens, expected state and raw output outside Git; retain exact artifacts, concise results and material limits in the existing release/integration record.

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

Both paths produce three OCI image directories, a digest-pinned chart, image-values.yaml, image digests and SHA256SUMS. For controller-only changes, the runtime directories contain independently retrieved unchanged images; do not retag or republish them. Retain these exact bytes and the source identity through the [candidate custody procedure](https://github.com/bartlapp/bartl-app/blob/main/docs/application-contract.md#package-delivery-and-qualification-method), then qualify them without rebuilding or repackaging. Candidate upload and stable publication must both be authorized; that authorization may cover the whole sequence. Keep `BUILD_SCOPE` selected above for the following commands.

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

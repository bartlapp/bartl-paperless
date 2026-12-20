// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const instance = basename(root).replace('bartl-', '');
const manual = readFileSync(join(root, 'README.md'), 'utf8');
const sharedRoot = resolve(root, '../bartl-app');
const shared = readFileSync(join(sharedRoot, 'docs/installation-access.md'), 'utf8');
function blocks(source, title) {
  const lines = source.split('\n');
  const start = lines.findIndex(line => /^#+ /.test(line) && line.replace(/^#+ /, '') === title);
  assert.notEqual(start, -1, title);
  let end = start + 1;
  while (end < lines.length && !/^#{2,6} /.test(lines[end])) end++;
  return [...lines.slice(start + 1, end).join('\n').matchAll(/\x60\x60\x60bash\n([\s\S]*?)\x60\x60\x60/g)].map(match => match[1]);
}
const select = blocks(manual, 'Retain application inputs')[0];
const bind = blocks(shared, 'Retain a protected input')[1];
const generate = blocks(shared, 'Generate a genuinely new secret')[0];
const supplied = blocks(shared, 'Retain a supplied secret')[0];
const retrieve = blocks(shared, 'Retrieve protected inputs');
const recover = blocks(manual, 'Recover working inputs on a replacement');
const rotation = blocks(manual, 'Rotate the OIDC client secret')[0];
const provider = [...manual.matchAll(/\x60\x60\x60bash\n([\s\S]*?)\x60\x60\x60/g)]
  .map(match => match[1]).find(script => script.includes('CLIENT_UUID=') && script.includes('INPUT_VALUE='));
assert.ok(provider, 'native client-secret GET extraction');
assert.doesNotMatch(provider, /secret\.json|--request|openssl rand|>.*secret/);
const keys = instance === 'forgejo'
  ? ['secret-key', 'internal-token', 'lfs-jwt-secret', 'bootstrap-password', 'oidc-client-secret']
  : ['secret-key', 'database-password', 'bootstrap-password', 'oidc-client-secret'];
const put = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); };
const ok = result => assert.equal(result.status, 0, result.stderr);

function fixture(t, service = instance) {
  const path = mkdtempSync(join(tmpdir(), instance + '-custody-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const work = join(path, 'installation');
  const store = join(path, 'store');
  const bin = join(path, 'bin');
  const install = join(work, 'clusters/base/applications', instance);
  const values = join(work, 'installation.yaml');
  mkdirSync(store, { recursive: true });
  mkdirSync(install, { recursive: true });
  const record = {
    schemaVersion: 1, customer: 'acme', installation: 'production',
    credentials: { passStore: 'store' }, services: { [service]: {} },
    providers: { cloud: { type: 'hetzner', scope: { project: 'synthetic' }, credentials: { environment: 'HCLOUD_TOKEN' } } },
    vms: { node: { provider: 'cloud', ownership: 'managed', configuration: { name: 'node', serverType: 'cpx32', location: 'hel1', image: 'debian-13' } } },
    clusters: { base: { management: 'self-managed', ownership: 'managed', nodes: { node: { role: 'server' } }, configuration: { distribution: 'k3s' } } },
    packages: { [instance]: { version: '1.0.0', chart: 'oci://ghcr.io/bartlapp/bartl-' + instance } },
    deployments: { [instance]: { instance: service, cluster: 'base', namespace: instance + '-blue', release: instance, package: instance } },
  };
  put(values, JSON.stringify(record));
  put(join(bin, 'pass'), '#!/bin/bash\nset -eu\ntest -z "' + '$' + '{INPUT_VALUE+x}"\ncase "$1" in\ninsert) test ! -e "$PASSWORD_STORE_DIR/$3.gpg"; mkdir -p "$PASSWORD_STORE_DIR/$(dirname "$3")"; cat > "$PASSWORD_STORE_DIR/$3.gpg" ;;\nshow) test -z "' + '$' + '{FAIL_DECRYPT:-}"; cat "$PASSWORD_STORE_DIR/$2.gpg" ;;\n*) exit 2 ;;\nesac\n');
  put(join(bin, 'curl'), '#!/bin/bash\nset -eu\ntest -z "' + '$' + '{INPUT_VALUE+x}"\nfor arg in "$@"; do case "$arg" in POST|PUT|DELETE|PATCH) exit 99 ;; esac; done\ncat >/dev/null\ncase "$*" in *openid-connect/token*) printf "AUTH\\n" >> "$CALLS"; printf \'{"access_token":"fresh-admin-token"}\'; exit 0 ;; esac\nprintf "GET\\n" >> "$CALLS"\ncase "$*" in *client-secret*) printf \'{"value":"%s"}\' "$PROVIDER_VALUE" ;; *) printf \'[{"id":"native-uuid","clientId":"client"}]\' ;; esac\n');
  chmodSync(join(bin, 'pass'), 0o700);
  chmodSync(join(bin, 'curl'), 0o700);
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, WORK_DIR: work, VALUES: values,
    PASSWORD_STORE_DIR: store, INSTALL_DIR: install, INSTANCE: service, DEPLOYMENT: instance,
    OIDC_CLIENT_ID: 'client', TOKEN: 'synthetic-token',
    ADMIN_URL: 'https://provider.invalid/admin/realms/synthetic', CLIENT_WORK: join(install, 'client-work'),
    CALLS: join(path, 'calls'), PROVIDER_VALUE: 'actual-provider-issued-value' };
  mkdirSync(env.CLIENT_WORK);
  function connections(directory) {
    const path = join(directory, instance + '-connections.yaml');
    put(path, JSON.stringify({ oidc: { requests: { [service]: { clientId: 'client' } } } }));
    env.CONNECTIONS = path;
  }
  connections(install);
  const run = (script, extra = {}, input) => spawnSync('bash', ['-c', script], { env: { ...env, ...extra }, encoding: 'utf8', input });
  const recordNow = () => { const result = run('yq -o=json \'.\' "$VALUES"'); ok(result); return JSON.parse(result.stdout); };
  const validate = () => ok(spawnSync('node', [join(sharedRoot, 'scripts/validate-installation.mjs'), values], { encoding: 'utf8' }));
  const retrieveOne = key => run('INPUT="' + key + '"\n' + retrieve[2] + '\n' + retrieve[3]);
  return { path, work, store, install, env, run, recordNow, validate, retrieveOne, connections };
}

test('complete application bindings, exact provider import, native formats and replacement rotation', t => {
  const f = fixture(t);
  f.validate();
  // Deliberately leave base64url selected before bootstrap: each package selection must reset it.
  for (const key of keys) {
    const entry = 'explicit/' + key;
    const producer = key === 'oidc-client-secret' ? provider + '\n' + supplied : generate;
    const result = f.run(select + '\n' + bind + '\n' + producer, { INPUT_KEY: key, SECRET_FORMAT: 'base64url',
      INPUT_VALUE: key === 'oidc-client-secret' ? 'inherited export must be removed' : undefined }, key + '\n' + entry + '\n');
    ok(result);
    assert.equal(result.stdout, '');
    const binding = f.recordNow().protectedInputs[key];
    assert.equal(binding.credential.passEntry, entry);
    const file = join(f.work, binding.destination.file);
    assert.equal(existsSync(file), false, 'custody precedes plaintext');
    const bytes = readFileSync(join(f.store, entry + '.gpg'), 'utf8');
    if (key === 'oidc-client-secret') assert.equal(bytes, f.env.PROVIDER_VALUE);
    else if (key === 'lfs-jwt-secret') {
      assert.match(bytes, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(Buffer.from(bytes, 'base64url').length, 32);
    } else assert.match(bytes, /^[0-9a-f]{64}$/);
    ok(f.retrieveOne(key));
    ok(f.retrieveOne(key));
    assert.equal(readFileSync(file, 'utf8'), bytes);
    f.validate();
  }
  if (instance === 'forgejo') {
    const sequence = 'INPUT_KEY=lfs-jwt-secret\n' + select + '\ntest "$SECRET_FORMAT" = base64url\nINPUT_KEY=bootstrap-password\n' + select + '\ntest "$SECRET_FORMAT" = hex';
    ok(f.run(sequence));
  }
  const withConsumer = f.recordNow();
  withConsumer.services.observer = {};
  withConsumer.protectedInputs['oidc-client-secret'].consumers = [{ kind: 'service', id: 'observer' }];
  put(f.env.VALUES, JSON.stringify(withConsumer));
  f.validate();
  assert.deepEqual(readdirSync(f.env.CLIENT_WORK), ['clients.json'], 'no secret-bearing response JSON');
  const native = blocks(manual, 'Render configuration')[0];
  if (instance === 'forgejo') {
    const consume = native.slice(native.indexOf('{\n  printf'), native.indexOf('\nCONFIG_SECRET='));
    ok(f.run(consume));
    const lfs = readFileSync(join(f.store, 'explicit/lfs-jwt-secret.gpg'), 'utf8');
    assert.ok(readFileSync(join(f.install, 'protected/app.ini'), 'utf8').includes('LFS_JWT_SECRET = ' + lfs + '\n'));
  } else {
    put(join(f.install, 'configuration.json'), JSON.stringify({ environment: {} }));
    const consume = native.slice(native.indexOf('jq --rawfile secretKey'), native.indexOf('\nif jq'));
    ok(f.run(consume));
    const rendered = JSON.parse(readFileSync(join(f.install, 'protected/environment.json'), 'utf8'));
    assert.equal(rendered.PAPERLESS_SECRET_KEY, readFileSync(join(f.store, 'explicit/secret-key.gpg'), 'utf8'));
    assert.equal(rendered.PAPERLESS_DBPASS, readFileSync(join(f.store, 'explicit/database-password.gpg'), 'utf8'));
  }
  const retained = readFileSync(join(f.store, 'explicit/oidc-client-secret.gpg'));
  const repeat = select + '\n' + bind + '\n' + provider + '\n' + supplied;
  ok(f.run(repeat, { INPUT_KEY: 'oidc-client-secret' }));
  assert.notEqual(f.run(repeat, { INPUT_KEY: 'oidc-client-secret', PROVIDER_VALUE: 'different-provider-value' }).status, 0);
  assert.deepEqual(readFileSync(join(f.store, 'explicit/oidc-client-secret.gpg')), retained);
  assert.notEqual(f.run(repeat, { INPUT_KEY: 'oidc-client-secret', FAIL_DECRYPT: 'yes' }).status, 0);
  assert.deepEqual(readFileSync(join(f.store, 'explicit/oidc-client-secret.gpg')), retained);
  assert.ok(readFileSync(f.env.CALLS, 'utf8').trim().split('\n').every(call => call === 'GET'));

  const target = join(f.work, 'clusters/base/applications', instance, 'deployments/green');
  mkdirSync(target, { recursive: true });
  f.env.INSTALL_DIR = target;
  f.connections(target);
  ok(f.run(recover[0]));
  f.validate();
  const recoveryScript = blocks(manual, 'Validate and retrieve required inputs')[0] + '\n' + retrieve[0] + '\nfor INPUT in "' + '$' + '{REQUIRED_INPUTS[@]}"; do\n' + retrieve[2] + '\n' + retrieve[3] + '\ndone';
  ok(f.run(recoveryScript));
  ok(f.run(recoveryScript));
  assert.equal(existsSync(join(target, 'protected/bootstrap/password')), false);
  assert.equal(existsSync(join(target, 'protected/bootstrap-password')), false);
  const binding = f.recordNow().protectedInputs['oidc-client-secret'];
  assert.equal(binding.destination.file, target.slice(f.work.length + 1) + '/protected/oidc-client-secret');
  assert.equal(binding.credential.passEntry, 'explicit/oidc-client-secret');
  assert.deepEqual(binding.consumers, [{ kind: 'service', id: 'observer' }]);
  const chooseRotation = select + '\n' + rotation + '\n' + bind + '\n' + provider + '\n' + supplied;
  ok(f.run(chooseRotation, { INPUT_KEY: 'oidc-client-secret', PROVIDER_VALUE: 'rotated-native-secret' }, 'rotation/oidc\n'));
  f.validate();
  assert.notEqual(f.retrieveOne('oidc-client-secret').status, 0, 'old working file cannot silently mask new custody');
  const targetFile = join(target, 'protected/oidc-client-secret');
  assert.equal(readFileSync(targetFile, 'utf8'), retained.toString());
  rmSync(targetFile);
  ok(f.retrieveOne('oidc-client-secret'));
  ok(f.retrieveOne('oidc-client-secret'));
  assert.equal(readFileSync(targetFile, 'utf8'), 'rotated-native-secret');
  assert.deepEqual(readFileSync(join(f.store, 'explicit/oidc-client-secret.gpg')), retained);
  assert.equal(readFileSync(join(f.install, 'protected/oidc-client-secret'), 'utf8'), retained.toString(), 'retired source copy stays unchanged');
});

test('full-length service IDs reuse explicit short binding IDs and reject ambiguous or missing inputs', t => {
  const f = fixture(t, 'a'.repeat(63));
  f.validate();
  const result = f.run(select + '\n' + bind, { INPUT_KEY: 'secret-key' }, 'short-key\nchosen/secret\n');
  ok(result);
  f.validate();
  assert.equal(f.recordNow().protectedInputs['short-key'].owner.id.length, 63);
  ok(f.run(select + '\n' + bind, { INPUT_KEY: 'secret-key' }));
  assert.notEqual(f.run(blocks(manual, 'Retain application inputs')[1]).status, 0, 'incomplete required set blocks retrieval');
  const record = f.recordNow();
  record.protectedInputs.duplicate = record.protectedInputs['short-key'];
  put(f.env.VALUES, JSON.stringify(record));
  assert.notEqual(f.run(select, { INPUT_KEY: 'secret-key' }).status, 0, 'ambiguous authoritative lookup blocks selection');
});

test('standalone provider delivery compares matching files and never overwrites a mismatch', t => {
  const f = fixture(t);
  mkdirSync(join(f.install, 'protected'));
  const standalone = [...manual.matchAll(/\x60\x60\x60bash\n([\s\S]*?)\x60\x60\x60/g)]
    .map(match => match[1]).find(script => script.includes('FILE="$INSTALL_DIR/protected/oidc-client-secret"'));
  assert.ok(standalone);
  const script = 'set -euo pipefail\nunset INPUT_VALUE\nINPUT_VALUE="$PROVIDER_VALUE"\n' + standalone;
  ok(f.run(script));
  ok(f.run(script));
  assert.notEqual(f.run(script, { PROVIDER_VALUE: 'different' }).status, 0);
  assert.equal(readFileSync(join(f.install, 'protected/oidc-client-secret'), 'utf8'), f.env.PROVIDER_VALUE);
  assert.deepEqual(readdirSync(f.store), []);
});

test('abandonment restores source destinations and cold rotation authenticates without setup-shell state', t => {
  const f = fixture(t);
  for (const key of keys) {
    const producer = key === 'oidc-client-secret'
      ? 'unset INPUT_VALUE\nINPUT_VALUE=original-native-secret\n' + supplied : generate;
    ok(f.run(select + '\n' + bind + '\n' + producer, { INPUT_KEY: key }, key + '\noriginal/' + key + '\n'));
    ok(f.retrieveOne(key));
  }
  const before = f.recordNow();
  before.services.observer = {};
  before.protectedInputs['oidc-client-secret'].consumers = [{ kind: 'service', id: 'observer' }];
  put(f.env.VALUES, JSON.stringify(before));
  const target = join(f.work, 'clusters/base/applications', instance, 'deployments/abandoned');
  mkdirSync(target, { recursive: true });
  f.env.INSTALL_DIR = target;
  f.connections(target);
  const recovery = recover[0] + '\n' + blocks(manual, 'Validate and retrieve required inputs')[0] + '\n' + retrieve[0] +
    '\nfor INPUT in "${REQUIRED_INPUTS[@]}"; do\n' + retrieve[2] + '\n' + retrieve[3] + '\ndone';
  ok(f.run(recovery));
  f.env.INSTALL_DIR = f.install;
  f.connections(f.install);
  ok(f.run(recovery));
  f.validate();
  for (const key of keys) assert.deepEqual(f.recordNow().protectedInputs[key], before.protectedInputs[key],
    'abandonment preserves encrypted entries, source destinations, ownership and consumers');
  const configured = f.recordNow();
  configured.services[instance].identityProvider = 'keycloak';
  configured.services.keycloak = {};
  configured.packages.keycloak = { version: '1.0.0', chart: 'oci://ghcr.io/bartlapp/bartl-keycloak' };
  configured.deployments.keycloak = { instance: 'keycloak', cluster: 'base', namespace: 'keycloak', release: 'keycloak', package: 'keycloak' };
  configured.resolved = { oidc: { bindings: { [instance]: {
    provider: 'keycloak', issuer: 'https://provider.invalid/realms/synthetic', clientId: 'client',
  } } } };
  put(f.env.VALUES, JSON.stringify(configured));
  put(join(f.work, 'clusters/base/applications/keycloak/connections.yaml'),
    JSON.stringify({ services: { keycloak: { endpoints: { https: { url: 'https://provider.invalid' } } } } }));
  put(join(f.install, 'protected/keycloak-admin/username'), 'authorized-admin');
  put(join(f.install, 'protected/keycloak-admin/password'), 'current-password');
  rmSync(f.env.CLIENT_WORK, { recursive: true });
  for (const key of ['TOKEN', 'CLIENT_WORK', 'ADMIN_URL', 'OIDC_CLIENT_ID', 'KC_DEPLOYMENT']) delete f.env[key];
  const authenticate = blocks(manual, 'Authenticate for a Keycloak secret read')[0];
  const cold = select + '\n' + rotation + '\n' + bind + '\n' + authenticate + '\n' + provider + '\n' + supplied +
    '\ntest -z "${INPUT_VALUE+x}"\ntest -z "${TOKEN+x}"\nrm -r "$CLIENT_WORK"';
  ok(f.run(cold, { INPUT_KEY: 'oidc-client-secret', PROVIDER_VALUE: 'source-rotated-native-secret' },
    'source/rotated-client\nkeycloak\n'));
  f.validate();
  assert.notEqual(f.retrieveOne('oidc-client-secret').status, 0);
  rmSync(join(f.install, 'protected/oidc-client-secret'));
  ok(f.retrieveOne('oidc-client-secret'));
  assert.equal(readFileSync(join(f.install, 'protected/oidc-client-secret'), 'utf8'), 'source-rotated-native-secret');
  assert.equal(readFileSync(join(target, 'protected/oidc-client-secret'), 'utf8'), 'original-native-secret');
  assert.equal(readFileSync(join(f.store, 'original/oidc-client-secret.gpg'), 'utf8'), 'original-native-secret');
  assert.deepEqual(readFileSync(f.env.CALLS, 'utf8').trim().split('\n'), ['AUTH', 'GET', 'GET']);
});

test('OIDC rotation preserves stopped and zero-replica intent without restart or Ready wait', t => {
  const f = fixture(t);
  const bin = join(f.path, 'bin/kubectl');
  put(bin, '#!/bin/bash\nset -eu\nprintf "%s\\n" "$*" >> "$KUBE_CALLS"\ncase "$*" in *" get "*) printf "%s" "$APPLICATION_JSON" ;; *" patch "*|*" scale "*) exit 99 ;; esac\n');
  chmodSync(bin, 0o700);
  const apply = blocks(manual, 'Rotate the OIDC client secret')[1];
  for (const spec of [{ running: false, replicas: 1 }, { running: true, replicas: 0 }, { running: true }, { running: true, replicas: 1 }]) {
    const calls = join(f.path, 'kubectl-calls');
    put(calls, '');
    ok(f.run('set -euo pipefail\n' + apply, { KUBE_CONTEXT: 'synthetic', NS: 'paperless',
      KUBE_CALLS: calls, APPLICATION_JSON: JSON.stringify({ spec }) }));
    const recorded = readFileSync(calls, 'utf8').trim().split('\n');
    assert.equal(recorded.length, spec.running && spec.replicas !== 0 ? 4 : 1);
    if (!spec.running || spec.replicas === 0) assert.ok(recorded.every(call => !/rollout|wait/.test(call)));
    assert.ok(recorded.every(call => !/patch|scale/.test(call)));
  }
});

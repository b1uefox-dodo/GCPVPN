import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import app from '../src/index.js';
import { D1Shim } from './d1-shim.mjs';

const GIB = 1073741824;
const ORIGIN = 'https://vpn.example.com';

async function makeMockEnv() {
  const db = new D1Shim();
  const migrationSql = readFileSync(resolve('migrations/0001_init.sql'), 'utf8');
  await db.exec(migrationSql);

  const loginCounts = new Map();
  const subCounts = new Map();

  // Generate a dummy valid PKCS8 RSA keypair in-memory for GCP JWT tests when needed
  const rsa = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', rsa.privateKey);
  const b64Key = btoa(String.fromCharCode(...new Uint8Array(pkcs8)));
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64Key}\n-----END PRIVATE KEY-----`;

  const sa1 = JSON.stringify({ client_email: 'sa1@tongshe.iam.gserviceaccount.com', private_key: pem, project_id: 'tongshe' });
  const sa2 = JSON.stringify({ client_email: 'sa2@p2.iam.gserviceaccount.com', private_key: pem, project_id: 'p2' });

  const env = {
    DB: db,
    ADMIN_PASSWORD: 'super-strong-test-password-12345',
    BILLING_TIMEZONE: 'Asia/Shanghai',
    PROFILE_NAME: 'TestVPN',
    AGENT_SYNC_INTERVAL_SEC: '60',
    SESSION_TTL_SECONDS: '3600',
    GCP_NODE_1_META: JSON.stringify({
      id: 'node1',
      name: '节点 1 · 俄勒冈',
      project: 'tongshe',
      zone: 'us-west1-b',
      vm: 'vps-ai-node',
      tag: 'US-Node-1',
      limitGiB: 550,
    }),
    GCP_SERVICE_ACCOUNT_JSON: sa1,
    VPN_CLIENT_CONFIG: JSON.stringify({
      port: 8443,
      sni: 'www.microsoft.com',
      public_key: 'PUBKEY_NODE_1',
      short_id: 'abcd1234',
      uuid: '00000000-0000-4000-8000-000000000001',
    }),
    GCP_NODE_2_META: JSON.stringify({
      id: 'node2',
      name: '节点 2 · 俄勒冈',
      project: 'p2',
      zone: 'us-west1-a',
      vm: 'vps-ai-node-2',
      tag: 'US-Node-2',
      limitGiB: 550,
      grpcPort: 8444,
    }),
    GCP_SERVICE_ACCOUNT_JSON_2: sa2,
    VPN_CLIENT_CONFIG_2: JSON.stringify({
      port: 8443,
      sni: 'www.apple.com',
      public_key: 'PUBKEY_NODE_2',
      short_id: 'ef567890',
      uuid: '00000000-0000-4000-8000-000000000002',
    }),
    LOGIN_LIMITER: {
      limit: async ({ key }) => {
        const n = (loginCounts.get(key) || 0) + 1;
        loginCounts.set(key, n);
        return { success: n <= 5 };
      },
    },
    SUB_LIMITER: {
      limit: async ({ key }) => {
        const n = (subCounts.get(key) || 0) + 1;
        subCounts.set(key, n);
        return { success: n <= 5 };
      },
    },
  };

  return { env, db, loginCounts, subCounts };
}

function makeCall(env) {
  return (path, init = {}) =>
    app.fetch(
      new Request(`${ORIGIN}${path}`, {
        ...init,
        headers: {
          'cf-connecting-ip': '203.0.113.10',
          ...(init.headers || {}),
        },
      }),
      env,
      {},
    );
}

async function loginAsAdmin(call, password, ip = '203.0.113.10') {
  return call('/login', {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'cf-connecting-ip': ip,
    },
    body: JSON.stringify({ password }),
  });
}

function extractSessionCookie(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}

// Stub global fetch for GCP OAuth + Compute + Monitoring during unit tests
const originalFetch = globalThis.fetch;
let mockGcpInstances = {};

function installGcpFetchMock() {
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    if (u === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-gcp-token' }), { status: 200 });
    }
    if (u.includes('monitoring.googleapis.com/v3/projects/')) {
      return new Response(
        JSON.stringify({
          timeSeries: [
            {
              points: [{ value: { int64Value: String(12 * GIB) } }],
            },
          ],
        }),
        { status: 200 },
      );
    }
    const instMatch = u.match(/compute\.googleapis\.com\/compute\/v1\/projects\/([^/]+)\/zones\/([^/]+)\/instances\/([^/?]+)(\/(start|stop))?$/);
    if (instMatch) {
      const vm = decodeURIComponent(instMatch[3]);
      const action = instMatch[5];
      const cur = mockGcpInstances[vm] || { status: 'TERMINATED', ip: null, id: '123456', machine: 'e2-micro' };
      if (action && options?.method === 'POST') {
        if (action === 'stop') {
          cur.status = 'STOPPING';
          cur.ip = null;
        } else if (action === 'start') {
          cur.status = 'PROVISIONING';
        }
        mockGcpInstances[vm] = cur;
        return new Response(JSON.stringify({ name: `op-${vm}-${action}` }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          id: cur.id,
          status: cur.status,
          machineType: `zones/us-west1-b/machineTypes/${cur.machine}`,
          networkInterfaces: cur.ip ? [{ accessConfigs: [{ natIP: cur.ip }] }] : [{}],
        }),
        { status: 200 },
      );
    }
    return originalFetch(url, options);
  };
}

try {
  installGcpFetchMock();
  mockGcpInstances = {
    'vps-ai-node': { id: '1001', status: 'RUNNING', ip: '34.3.104.146', machine: 'e2-micro' },
    'vps-ai-node-2': { id: '1002', status: 'TERMINATED', ip: null, machine: 'e2-micro' },
  };

  // 1. Auth, CSRF, Cookie tampering, Rate Limiting, Logout
  {
    const { env } = await makeMockEnv();
    const call = makeCall(env);

    assert.equal((await call('/api/nodes')).status, 401);
    assert.equal((await call('/')).status, 302);
    assert.equal(
      (
        await call('/login', {
          method: 'POST',
          headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
          body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
        })
      ).status,
      403,
    );
    assert.equal((await loginAsAdmin(call, 'wrong-password')).status, 401);

    const good = await loginAsAdmin(call, env.ADMIN_PASSWORD);
    assert.equal(good.status, 200);
    const setCookie = good.headers.get('set-cookie');
    assert.match(setCookie, /__Host-node_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Secure/);

    const cookie = extractSessionCookie(good);
    assert.equal((await call('/api/nodes', { headers: { cookie } })).status, 200);
    assert.equal(
      (await call('/api/nodes', { headers: { cookie: cookie.replace(/node_session=./, 'node_session=X') } })).status,
      401,
    );

    const logoutRes = await call('/logout', {
      method: 'POST',
      headers: { origin: ORIGIN, cookie },
    });
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get('set-cookie'), /Max-Age=0/);

    // Exhaust rate limit for IP 203.0.113.10 (already made 2 attempts above, 3 more -> 5, 6th -> 429)
    for (let i = 0; i < 3; i += 1) {
      await loginAsAdmin(call, 'wrong-password');
    }
    assert.equal((await loginAsAdmin(call, env.ADMIN_PASSWORD)).status, 429);
    // Different IP still works
    assert.equal((await loginAsAdmin(call, env.ADMIN_PASSWORD, '203.0.113.99')).status, 200);
    console.log('PASS: Auth, CSRF, cookie tampering, logout, and login rate limit');
  }

  // 2. Multi-node GCP status & action + D1 persistence
  {
    const { env } = await makeMockEnv();
    const call = makeCall(env);
    const cookie = extractSessionCookie(await loginAsAdmin(call, env.ADMIN_PASSWORD));
    const authHeaders = { cookie, origin: ORIGIN, 'content-type': 'application/json' };

    const statusRes = await call('/api/status', { headers: { cookie } });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.nodes.length, 2);
    assert.equal(statusJson.nodes[0].status, 'RUNNING');
    assert.equal(statusJson.nodes[0].ip, '34.3.104.146');
    assert.equal(statusJson.nodes[0].traffic.bytes, 12 * GIB);
    assert.equal(statusJson.nodes[1].status, 'TERMINATED');

    // Stopping a TERMINATED node returns 409
    const badStop = await call('/api/action', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ node: 'node2', action: 'stop' }),
    });
    assert.equal(badStop.status, 409);

    // Starting node2 succeeds
    const goodStart = await call('/api/action', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ node: 'node2', action: 'start' }),
    });
    assert.equal(goodStart.status, 200);
    console.log('PASS: Multi-node GCP status, Cloud Monitoring egress, and start/stop guards');
  }

  // 3. Users CRUD, Per-Node Quota Matrix, Agent Sync Idempotency, Cutoff, Month Rollover, Subscriptions
  {
    const { env, db } = await makeMockEnv();
    const call = makeCall(env);
    const cookie = extractSessionCookie(await loginAsAdmin(call, env.ADMIN_PASSWORD));
    const authHeaders = { cookie, origin: ORIGIN, 'content-type': 'application/json' };

    // Sync nodes into D1 first and refresh GCP status so node1=RUNNING, node2=TERMINATED
    mockGcpInstances['vps-ai-node'] = { id: '1001', status: 'RUNNING', ip: '34.3.104.146', machine: 'e2-micro' };
    mockGcpInstances['vps-ai-node-2'] = { id: '1002', status: 'RUNNING', ip: '35.212.161.169', machine: 'e2-micro' };
    await call('/api/status', { headers: { cookie } });

    // Generate agent tokens for node1 & node2 (hash only stored in DB)
    const tok1Res = await call('/api/nodes/node1/token', { method: 'POST', headers: authHeaders, body: '{}' });
    assert.equal(tok1Res.status, 200);
    const tok1 = (await tok1Res.json()).token;
    assert.ok(tok1.length >= 32);

    const dbNode1 = await db.prepare('SELECT agent_token_hash FROM nodes WHERE id = ?').bind('node1').first();
    assert.ok(dbNode1.agent_token_hash);
    assert.notEqual(dbNode1.agent_token_hash, tok1);

    const tok2Res = await call('/api/nodes/node2/token', { method: 'POST', headers: authHeaders, body: '{}' });
    const tok2 = (await tok2Res.json()).token;

    // Create two users: Alice (node1: 1 GiB, node2: 2 GiB) & Bob (node1: unlimited, node2: disabled)
    const aliceRes = await call('/api/users', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Alice',
        note: 'Primary',
        quotas: [
          { node_id: 'node1', enabled: true, quota_gib: 1 },
          { node_id: 'node2', enabled: true, quota_gib: 2 },
        ],
      }),
    });
    assert.equal(aliceRes.status, 201);
    const alice = (await aliceRes.json()).user;

    const bobRes = await call('/api/users', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Bob',
        quotas: [
          { node_id: 'node1', enabled: true, quota_gib: null },
          { node_id: 'node2', enabled: false, quota_gib: null },
        ],
      }),
    });
    assert.equal(bobRes.status, 201);
    const bob = (await bobRes.json()).user;

    // Unauthorized agent sync fails
    assert.equal(
      (
        await call('/api/agent/sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' },
          body: JSON.stringify({ node_id: 'node1' }),
        })
      ).status,
      401,
    );

    // Node1 agent sync: reports 0.6 GiB upload + 0.5 GiB download (= 1.1 GiB > 1 GiB quota!) for Alice
    const batchId = 'batch-1111';
    const syncPayload = {
      node_id: 'node1',
      batch_id: batchId,
      ip: '34.3.104.200',
      local_tx_bytes: 5 * GIB,
      local_tx_cycle: '2026-12',
      xray_version: 'Xray 25.1.1',
      deltas: [
        { user_id: alice.id, upload_bytes: Math.floor(0.6 * GIB), download_bytes: Math.floor(0.5 * GIB) },
        { user_id: bob.id, upload_bytes: 1000, download_bytes: 2000 },
        { user_id: 'u_deleted_user', upload_bytes: 999, download_bytes: 999 }, // should be ignored safely
      ],
    };

    const sync1 = await call('/api/agent/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok1}` },
      body: JSON.stringify(syncPayload),
    });
    assert.equal(sync1.status, 200);
    const sync1Json = await sync1.json();
    assert.equal(sync1Json.ok, true);
    assert.equal(sync1Json.duplicate, false);
    // Alice exceeded 1 GiB on node1, so node1 allowed_users must ONLY contain Bob!
    assert.deepEqual(
      sync1Json.allowed_users.map((u) => u.user_id),
      [bob.id],
    );

    // Duplicate retry with same batch_id must be idempotent (no double-counting)
    const syncRetry = await call('/api/agent/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok1}` },
      body: JSON.stringify(syncPayload),
    });
    assert.equal(syncRetry.status, 200);
    const syncRetryJson = await syncRetry.json();
    assert.equal(syncRetryJson.duplicate, true);

    // Node2 agent sync: Alice has 0 used on node2 (quota 2 GiB), Bob is disabled on node2 -> ONLY Alice allowed!
    const sync2 = await call('/api/agent/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok2}` },
      body: JSON.stringify({ node_id: 'node2', ip: '35.212.161.169', deltas: [] }),
    });
    assert.equal(sync2.status, 200);
    const sync2Json = await sync2.json();
    assert.deepEqual(
      sync2Json.allowed_users.map((u) => u.user_id),
      [alice.id],
    );

    // Second idle heartbeat within 5 minutes succeeds with 0 node heartbeat rewrite
    const beforeIdleNode2 = await db.prepare('SELECT agent_last_seen_at FROM nodes WHERE id = ?').bind('node2').first();
    const sync2Idle = await call('/api/agent/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok2}` },
      body: JSON.stringify({ node_id: 'node2', ip: '35.212.161.169', deltas: [] }),
    });
    assert.equal(sync2Idle.status, 200);
    const sync2IdleJson = await sync2Idle.json();
    assert.equal(sync2IdleJson.ok, true);
    assert.deepEqual(
      sync2IdleJson.allowed_users.map((u) => u.user_id),
      [alice.id],
    );
    const afterIdleNode2 = await db.prepare('SELECT agent_last_seen_at FROM nodes WHERE id = ?').bind('node2').first();
    assert.equal(afterIdleNode2.agent_last_seen_at, beforeIdleNode2.agent_last_seen_at);

    // Check Alice's dynamic subscription:
    // Node1 updated IP to 34.3.104.200 via agent heartbeat, BUT Alice exceeded Node1 quota -> excluded!
    // Node2 is RUNNING (35.212.161.169) and Alice has quota left -> included!
    const subRes = await call(`/sub/${alice.sub_token}`);
    assert.equal(subRes.status, 200);
    const userinfo = subRes.headers.get('subscription-userinfo');
    assert.ok(userinfo);
    assert.match(userinfo, new RegExp(`upload=${Math.floor(0.6 * GIB)}`));
    assert.match(userinfo, new RegExp(`download=${Math.floor(0.5 * GIB)}`));
    assert.match(userinfo, new RegExp(`total=${3 * GIB}`));
    assert.doesNotMatch(userinfo, /expire=/); // omitted when expire_at is null

    const decodedSub = atob(await subRes.text());
    assert.doesNotMatch(decodedSub, /34\.3\.104\.200/);
    assert.match(decodedSub, new RegExp(`vless://${alice.uuid}@35\\.212\\.161\\.169:8443`));
    assert.match(
      decodedSub,
      new RegExp(`vless://${alice.uuid}@35\\.212\\.161\\.169:8444\\?encryption=none&security=reality.*type=grpc&serviceName=grpc&mode=gun#US-Node-2-H2`),
    );

    // Clash YAML auto-detection via User-Agent
    const clashRes = await call(`/sub/${alice.sub_token}`, {
      headers: { 'user-agent': 'ClashMetaForAndroid/2.10' },
    });
    assert.equal(clashRes.status, 200);
    const clashYaml = await clashRes.text();
    assert.match(clashYaml, /type: vless/);
    assert.match(clashYaml, /public-key: "PUBKEY_NODE_2"/);
    assert.match(clashYaml, new RegExp(`uuid: "${alice.uuid}"`));
    assert.match(clashYaml, /support-x25519mlkem768: true/);
    assert.match(clashYaml, /name: "US-Node-2-H2"/);
    assert.match(clashYaml, /network: grpc/);
    assert.match(clashYaml, /grpc-service-name: "grpc"/);
    assert.match(clashYaml, /GEOIP,CN,DIRECT,no-resolve\n  - AND,\(\(NETWORK,UDP\),\(DST-PORT,443\)\),REJECT\n  - MATCH,PROXY/);
    assert.equal((clashYaml.match(/GEOIP,LAN,DIRECT/g) || []).length, 1);

    // Check Bob's subscription: only Node1 (with agent-updated IP 34.3.104.200!)
    const bobSub = await call(`/sub/${bob.sub_token}?format=raw`);
    assert.equal(bobSub.status, 200);
    const bobRaw = await bobSub.text();
    assert.match(bobRaw, new RegExp(`vless://${bob.uuid}@34\\.3\\.104\\.200:8443`));
    assert.doesNotMatch(bobRaw, /35\.212\.161\.169/);

    // Reset Alice's UUID & sub_token: old sub_token returns 404, new sub_token works with new UUID
    const oldToken = alice.sub_token;
    const oldUuid = alice.uuid;
    const resetRes = await call(`/api/users/${alice.id}/reset`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reset_uuid: true, reset_token: true }),
    });
    assert.equal(resetRes.status, 200);
    const aliceReset = (await resetRes.json()).user;
    assert.notEqual(aliceReset.uuid, oldUuid);
    assert.notEqual(aliceReset.sub_token, oldToken);
    assert.equal((await call(`/sub/${oldToken}`)).status, 404);
    assert.equal((await call(`/sub/${aliceReset.sub_token}`)).status, 200);

    // SUB_LIMITER test: 5 calls from 203.0.113.10 already reached -> 6th returns 429
    assert.equal((await call(`/sub/${aliceReset.sub_token}`)).status, 429);

    // Agent offline marks node2 TERMINATED & clears IP -> Alice's sub now has 0 nodes
    const offRes = await call('/api/agent/offline', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok2}` },
      body: JSON.stringify({ node_id: 'node2' }),
    });
    assert.equal(offRes.status, 200);
    const afterOff = await call(`/sub/${aliceReset.sub_token}?format=raw`, {
      headers: { 'cf-connecting-ip': '203.0.113.77' },
    });
    assert.equal(afterOff.status, 200);
    assert.equal((await afterOff.text()).trim(), '');

    // Stale heartbeat GCP reconcile test: if node2 has RUNNING in DB but stale timestamp, /sub refreshes from mock GCP
    await db
      .prepare("UPDATE nodes SET status = 'RUNNING', current_ip = '1.2.3.4', agent_last_seen_at = 1, gcp_synced_at = 1 WHERE id = 'node2'")
      .run();
    mockGcpInstances['vps-ai-node-2'] = { id: '1002', status: 'RUNNING', ip: '35.212.161.222', machine: 'e2-micro' };
    const reconciledSub = await call(`/sub/${aliceReset.sub_token}?format=raw`, {
      headers: { 'cf-connecting-ip': '203.0.113.78' },
    });
    assert.equal(reconciledSub.status, 200);
    assert.match(await reconciledSub.text(), /35\.212\.161\.222:8443/);

    // Month rollover reset test: insert historical usage for 2020-01 on node1 for Alice; current cycle still respects quota
    await db
      .prepare('INSERT INTO usage_monthly (cycle_key, user_id, node_id, upload_bytes, download_bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('2020-01', aliceReset.id, 'node2', 99 * GIB, 99 * GIB, 1000)
      .run();
    const afterHistSync = await call('/api/agent/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok2}` },
      body: JSON.stringify({ node_id: 'node2', ip: '35.212.161.222', deltas: [] }),
    });
    assert.equal(afterHistSync.status, 200);
    const afterHistJson = await afterHistSync.json();
    assert.deepEqual(
      afterHistJson.allowed_users.map((u) => u.user_id),
      [aliceReset.id],
    );

    // Audit log captured events
    const auditRes = await call('/api/audit', { headers: { cookie } });
    assert.equal(auditRes.status, 200);
    const auditJson = await auditRes.json();
    assert.ok(auditJson.logs.length >= 4);

    console.log('PASS: Users, per-node quotas, agent sync idempotency, cutoff, reset, and dynamic subscriptions');
  }

  // Test 4: Opt-in IPFoxy residential nodes + Claude-only routing + isolation
  {
    const { env, db } = await makeMockEnv();
    env.GCP_NODE_10_META = JSON.stringify({
      id: 'ipfoxy1',
      name: '家宽 1 · AWS 新加坡 · IPFoxy',
      tag: 'AWS-新加坡-家宽',
      role: 'ipfoxy',
      private: true,
      staticIp: '3.1.134.85',
      staticIpv6: '2406:da18:1b7d:7700:f5b3:fa62:825:414d',
      limitGiB: 1000,
    });
    env.VPN_CLIENT_CONFIG_10 = JSON.stringify({
      port: 443,
      flow: 'xtls-rprx-vision',
      fp: 'chrome',
      sni: 'itunes.apple.com',
      public_key: 'IPFOXY_PUB',
      short_id: 'abcd1234',
      uuid: '11111111-1111-4111-8111-111111111111',
      static_auth: true,
      hy2_port: 28443,
      hy2_password: 'hy2-secret-pass',
      hy2_obfs: 'salamander',
      hy2_obfs_password: 'obfs-secret-pass',
      hy2_sni: 'www.bing.com',
      hy2_up: '10 Mbps',
      hy2_down: '20 Mbps',
    });
    env.GCP_NODE_13_META = JSON.stringify({
      id: 'aws_sg',
      name: 'AWS 1 · 新加坡直出 · 2TB',
      tag: 'AWS-新加坡-直出',
      private: true,
      staticIp: '3.1.134.85',
      staticIpv6: '2406:da18:1b7d:7700:f5b3:fa62:825:414d',
      limitGiB: 2048,
    });
    env.VPN_CLIENT_CONFIG_13 = JSON.stringify({
      port: 8443,
      flow: 'xtls-rprx-vision',
      fp: 'chrome',
      sni: 'itunes.apple.com',
      public_key: 'AWS_SG_PUB',
      short_id: '1234abcd',
      hy2_port: 28444,
      hy2_password: 'aws-hy2-pass',
      hy2_sni: 'www.bing.com',
    });
    env.GCP_NODE_15_META = JSON.stringify({
      id: 'ipfoxy4',
      name: '家宽 4 · AWS 东京 · IPFoxy',
      tag: 'AWS-东京-家宽',
      role: 'ipfoxy',
      private: true,
      staticIp: '57.181.233.122',
      staticIpv6: '2406:da14:9d:8b00:fa3e:9f96:609c:7587',
      limitGiB: 2048,
    });
    env.VPN_CLIENT_CONFIG_15 = env.VPN_CLIENT_CONFIG_10;

    const call = makeCall(env);
    const login = await loginAsAdmin(call, env.ADMIN_PASSWORD);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const authHeaders = { cookie, origin: ORIGIN, 'content-type': 'application/json' };

    // Sync nodes & mark node1 RUNNING
    await call('/api/nodes', { headers: { cookie } });
    await db.prepare("UPDATE nodes SET status = 'RUNNING', current_ip = '34.3.104.146' WHERE id = 'node1'").run();

    // 1. Default new user must NOT get private ipfoxy1 node
    const u1Res = await call('/api/users', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'normal_user' }),
    });
    const u1 = (await u1Res.json()).user;
    const sub1 = await (await call(`/sub/${u1.sub_token}?format=clash`, { headers: { 'cf-connecting-ip': '203.0.113.81' } })).text();
    assert.doesNotMatch(sub1, /AWS-新加坡-家宽/);
    assert.doesNotMatch(sub1, /CLAUDE/);

    // 2. Owner user with general (node1 + aws_sg) + ipfoxy (SG + JP) gets layered AUTO (AUTO-HY2 -> AUTO-VISION) and layered CLAUDE-AUTO (家宽-新加坡 -> 家宽-东京)
    const u2Res = await call('/api/users', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'owner_user',
        quotas: [
          { node_id: 'node1', enabled: true },
          { node_id: 'node2', enabled: false },
          { node_id: 'aws_sg', enabled: true },
          { node_id: 'ipfoxy1', enabled: true },
          { node_id: 'ipfoxy4', enabled: true },
        ],
      }),
    });
    const u2 = (await u2Res.json()).user;
    const sub2 = await (await call(`/sub/${u2.sub_token}?format=clash`, { headers: { 'cf-connecting-ip': '203.0.113.82' } })).text();
    assert.match(sub2, /name: "AWS-新加坡-家宽-Vision"/);
    assert.match(sub2, /name: "AWS-新加坡-家宽-Hy2"/);
    assert.match(sub2, /type: hysteria2/);
    assert.match(sub2, /name: "AUTO"\n    type: fallback\n    url: "http:\/\/cp\.cloudflare\.com\/generate_204"\n    interval: 60\n    lazy: false\n    proxies:\n      - "AUTO-HY2"\n      - "AUTO-VISION"/);
    assert.match(sub2, /name: "AUTO-HY2"\n    type: url-test/);
    assert.match(sub2, /name: "AUTO-VISION"\n    type: url-test/);
    assert.match(sub2, /name: "CLAUDE"/);
    assert.match(sub2, /name: "CLAUDE-AUTO"\n    type: fallback\n    url: "http:\/\/cp\.cloudflare\.com\/generate_204"\n    interval: 60\n    lazy: false\n    proxies:\n      - "家宽-新加坡"\n      - "家宽-东京"/);
    assert.match(sub2, /name: "家宽-新加坡"\n    type: fallback[\s\S]*?- "家宽-新加坡-Hy2"\n      - "家宽-新加坡-Vision"/);
    assert.match(sub2, /name: "家宽-新加坡-Hy2"\n    type: url-test/);
    assert.match(sub2, /DOMAIN-SUFFIX,claude\.ai,CLAUDE/);
    assert.match(sub2, /DOMAIN-SUFFIX,anthropic\.com,CLAUDE/);
    assert.match(sub2, /GEOSITE,cn,DIRECT/);
    assert.match(sub2, /GEOIP,LAN,DIRECT,no-resolve\n/);
    assert.match(sub2, /GEOIP,CN,DIRECT,no-resolve\n/);
    assert.equal((sub2.match(/GEOIP,LAN,DIRECT/g) || []).length, 1);
    assert.doesNotMatch(sub2, /openai\.com/);

    // 3. Dedicated TikTok/Claude user with ONLY ipfoxy1 + ipfoxy4 gets IPFOXY-AUTO (家宽-新加坡 -> 家宽-东京), NO GEOSITE/GEOIP CN DIRECT, NO UDP/443 REJECT
    const u3Res = await call('/api/users', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'tiktok_only',
        quotas: [
          { node_id: 'node1', enabled: false },
          { node_id: 'node2', enabled: false },
          { node_id: 'ipfoxy1', enabled: true },
          { node_id: 'ipfoxy4', enabled: true },
        ],
      }),
    });
    const u3 = (await u3Res.json()).user;
    const sub3 = await (await call(`/sub/${u3.sub_token}?format=clash`, { headers: { 'cf-connecting-ip': '203.0.113.83' } })).text();
    assert.match(sub3, /name: "AWS-新加坡-家宽-Vision"/);
    assert.match(sub3, /name: "IPFOXY-AUTO"\n    type: fallback\n    url: "http:\/\/cp\.cloudflare\.com\/generate_204"\n    interval: 60\n    lazy: false\n    proxies:\n      - "家宽-新加坡"\n      - "家宽-东京"/);
    assert.doesNotMatch(sub3, /US-Node-1/);
    assert.doesNotMatch(sub3, /GEOSITE,cn,DIRECT/);
    assert.doesNotMatch(sub3, /GEOIP,CN,DIRECT/);
    assert.doesNotMatch(sub3, /DST-PORT,443.*REJECT/);

    console.log('PASS: IPFoxy opt-in isolation, Claude-only routing, and dedicated residential user mode');
  }
} finally {
  globalThis.fetch = originalFetch;
}

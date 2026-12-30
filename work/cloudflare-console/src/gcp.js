export const GIB = 1073741824;

const enc = new TextEncoder();
const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

export function parseJson(raw, label) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${label} 格式无效`);
  }
}

function buildNode(id, idx, defaults, meta, saRaw, vpnRaw) {
  const sa = saRaw ? parseJson(saRaw, `${id} GCP 密钥`) : null;
  const vpn = vpnRaw ? parseJson(vpnRaw, `${id} 客户端配置`) : null;
  const project = meta?.project || vpn?.project || sa?.project_id || defaults.project || '';
  const zone = meta?.zone || vpn?.zone || defaults.zone || 'us-west1-b';
  const vm = meta?.vm || vpn?.vm || defaults.vm || `vps-ai-node-${idx}`;
  const region = meta?.region || vpn?.region || defaults.region || 'Google Cloud · 俄勒冈';
  const name = meta?.name || vpn?.name || defaults.name || `节点 ${idx}${project ? ` · ${project}` : ''}`;
  const tag = meta?.tag || vpn?.tag || defaults.tag || `GCP-US-West-AI-Node-${idx}`;
  const limitGiB = Number(meta?.limitGiB || vpn?.limitGiB || defaults.limitGiB || 550);
  const grpcPortRaw = Number(meta?.grpcPort || vpn?.grpc_port || defaults.grpcPort || 0);
  const grpcPort = Number.isFinite(grpcPortRaw) && grpcPortRaw > 0 ? Math.floor(grpcPortRaw) : null;
  const grpcServiceName = String(meta?.grpcServiceName || vpn?.grpc_service_name || defaults.grpcServiceName || 'grpc');
  const role = String(meta?.role || defaults.role || 'general');
  const defaultEnabled =
    meta?.defaultEnabled !== undefined
      ? Boolean(meta.defaultEnabled)
      : meta?.private === true || role === 'ipfoxy'
        ? false
        : true;
  const staticIp = meta?.staticIp ? String(meta.staticIp).trim() : null;
  const staticIpv6 = meta?.staticIpv6 ? String(meta.staticIpv6).trim() : null;
  const ipFromNode = meta?.ipFromNode ? String(meta.ipFromNode).trim() : null;
  return {
    id,
    name,
    project,
    zone,
    vm,
    region,
    tag,
    limitGiB,
    grpcPort,
    grpcServiceName,
    role,
    defaultEnabled,
    staticIp,
    staticIpv6,
    ipFromNode,
    sa,
    vpn,
  };
}

export function resolveNodes(env) {
  const nodes = [];
  const seen = new Set();
  const pushNode = (node) => {
    if (!node || !node.id || seen.has(node.id)) return;
    seen.add(node.id);
    nodes.push(node);
  };

  pushNode(
    buildNode(
      'node1',
      1,
      {
        name: '节点 1 · tongshe',
        project: 'tongshe',
        zone: 'us-west1-b',
        vm: 'vps-ai-node',
        region: 'Google Cloud · 俄勒冈',
        tag: 'GCP-US-West-AI-Node',
        limitGiB: 550,
      },
      parseJson(env.GCP_NODE_1_META, 'node1 元数据'),
      env.GCP_SERVICE_ACCOUNT_JSON,
      env.VPN_CLIENT_CONFIG,
    ),
  );

  for (let i = 2; i <= 16; i += 1) {
    const metaRaw = env[`GCP_NODE_${i}_META`];
    const saRaw = env[`GCP_SERVICE_ACCOUNT_JSON_${i}`];
    const vpnRaw = env[`VPN_CLIENT_CONFIG_${i}`];
    if (!metaRaw && !saRaw && !vpnRaw) continue;
    const meta = parseJson(metaRaw, `node${i} 元数据`);
    const id = meta?.id || `node${i}`;
    pushNode(
      buildNode(
        id,
        i,
        {
          region: 'Google Cloud · 俄勒冈',
          limitGiB: 550,
        },
        meta,
        saRaw,
        vpnRaw,
      ),
    );
  }

  if (env.GCP_NODES_JSON) {
    const list = parseJson(env.GCP_NODES_JSON, 'GCP_NODES_JSON');
    if (!Array.isArray(list)) throw new Error('GCP_NODES_JSON 必须是数组');
    list.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const n = nodes.length + 1;
      const id = item.id || `node${n}`;
      pushNode(
        buildNode(
          id,
          idx + 1,
          {
            name: item.name,
            project: item.project,
            zone: item.zone || 'us-west1-b',
            vm: item.vm || `vps-ai-node-${n}`,
            region: item.region || 'Google Cloud · 俄勒冈',
            tag: item.tag || `GCP-Node-${n}`,
            limitGiB: item.limitGiB || 550,
          },
          item,
          item.serviceAccount || item.gcpServiceAccountJson,
          item.vpnConfig || item.vpnClientConfig,
        ),
      );
    });
  }

  return nodes;
}

export function getCycleKey(timezone = 'Asia/Shanghai', date = new Date()) {
  const tz = typeof timezone === 'string' && timezone.trim() ? timezone.trim() : 'Asia/Shanghai';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    if (map.year && map.month) return `${map.year}-${map.month}`;
  } catch {
    // Fallback to Asia/Shanghai if an invalid BILLING_TIMEZONE was configured.
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}`;
}

export function instanceBase(node) {
  return `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(node.project)}/zones/${encodeURIComponent(node.zone)}/instances/${encodeURIComponent(node.vm)}`;
}

export async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const body = b64url(
    enc.encode(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 300,
      }),
    ),
  );
  const rawKey = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const keyBytes = Uint8Array.from(atob(rawKey), (c) => c.charCodeAt(0));
  const priv = await crypto.subtle.importKey(
    'pkcs8',
    keyBytes,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', priv, enc.encode(`${head}.${body}`));
  const assertion = `${head}.${body}.${b64url(signature)}`;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!r.ok) throw new Error('Google 身份验证失败');
  const data = await r.json();
  return data.access_token;
}

export async function gcpApi(accessToken, url, options = {}) {
  const r = await fetch(url, {
    ...options,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...options.headers,
    },
  });
  if (!r.ok) throw new Error(`Google Cloud 返回 ${r.status}`);
  return r.json();
}

export async function fetchInstanceState(node) {
  if (!node?.sa) throw new Error('尚未连接 Google Cloud');
  if (!node.project || !node.vm) throw new Error('缺少项目 ID 或实例名称');
  const accessToken = await getAccessToken(node.sa);
  const v = await gcpApi(accessToken, instanceBase(node));
  return {
    accessToken,
    status: v.status || 'UNKNOWN',
    ip: v.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP || null,
    machine: v.machineType?.split('/').pop() || null,
    instanceId: v.id ? String(v.id) : null,
  };
}

export async function fetchPacificMonthlyEgress(accessToken, project, instanceId) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const first = new Date(`${map.year}-${map.month}-01T08:00:00Z`);
  if (
    ['00', '24'].includes(
      new Date(`${map.year}-${map.month}-01T07:00:00Z`).toLocaleString('en-US', {
        timeZone: 'America/Los_Angeles',
        hour: '2-digit',
        hour12: false,
      }),
    )
  ) {
    first.setUTCHours(7);
  }
  const q = new URLSearchParams({
    filter: `metric.type="compute.googleapis.com/instance/network/sent_bytes_count" AND resource.type="gce_instance" AND resource.label.instance_id="${instanceId}"`,
    'interval.startTime': first.toISOString(),
    'interval.endTime': now.toISOString(),
    'aggregation.alignmentPeriod': '3600s',
    'aggregation.perSeriesAligner': 'ALIGN_SUM',
    view: 'FULL',
  });
  let sum = 0;
  let next;
  do {
    if (next) q.set('pageToken', next);
    const d = await gcpApi(
      accessToken,
      `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(project)}/timeSeries?${q}`,
    );
    for (const ts of d.timeSeries || []) {
      for (const point of ts.points || []) {
        sum += Number(point.value?.int64Value ?? point.value?.doubleValue ?? 0);
      }
    }
    next = d.nextPageToken;
  } while (next);

  return {
    bytes: sum,
    cycle: `${map.year}-${map.month}`,
    source: 'Cloud Monitoring',
    note: '统计有延迟（太平洋账期），仅供参考；停机由服务器本地计数器独立执行。',
  };
}

export async function fetchNodeLiveStatus(node) {
  if (!node.sa) return { error: '尚未连接 Google Cloud' };
  if (!node.project || !node.vm) return { error: '缺少项目 ID 或实例名称' };
  const state = await fetchInstanceState(node);
  let traffic = null;
  let trafficError = null;
  if (state.instanceId) {
    try {
      traffic = await fetchPacificMonthlyEgress(state.accessToken, node.project, state.instanceId);
    } catch {
      trafficError = '用量暂不可用';
    }
  } else {
    trafficError = '缺少实例 ID';
  }
  return {
    status: state.status,
    ip: state.ip,
    machine: state.machine,
    instanceId: state.instanceId,
    traffic,
    trafficError,
  };
}

export async function performNodeAction(node, action) {
  if (!['start', 'stop'].includes(action)) throw new Error('不支持的操作');
  const state = await fetchInstanceState(node);
  if ((action === 'stop' && state.status !== 'RUNNING') || (action === 'start' && state.status !== 'TERMINATED')) {
    const err = new Error(`节点当前状态不允许此操作：${state.status}`);
    err.statusCode = 409;
    throw err;
  }
  const op = await gcpApi(state.accessToken, `${instanceBase(node)}/${action}`, { method: 'POST' });
  return {
    operation: op.name,
    previousStatus: state.status,
    nextExpectedStatus: action === 'start' ? 'PROVISIONING' : 'STOPPING',
  };
}

function formatUriHost(ip) {
  const s = String(ip || '').trim();
  return s.includes(':') && !s.startsWith('[') ? `[${s}]` : s;
}

export function buildVlessUri(vpnConfig, ip, uuid, displayTag) {
  const port = Number(vpnConfig?.port || 8443);
  const actualUuid = uuid || vpnConfig?.uuid || '';
  const flow = vpnConfig?.flow || 'xtls-rprx-vision';
  const fp = vpnConfig?.fp || 'chrome';
  const sni = vpnConfig?.sni || '';
  const pbk = vpnConfig?.public_key || '';
  const sid = vpnConfig?.short_id || '';
  const tag = displayTag || vpnConfig?.tag || 'GCP-Node';
  return `vless://${encodeURIComponent(actualUuid)}@${formatUriHost(ip)}:${port}?encryption=none&flow=${encodeURIComponent(flow)}&security=reality&sni=${encodeURIComponent(sni)}&fp=${encodeURIComponent(fp)}&pbk=${encodeURIComponent(pbk)}&sid=${encodeURIComponent(sid)}&type=tcp#${encodeURIComponent(tag)}`;
}

export function buildVlessGrpcUri(vpnConfig, ip, uuid, displayTag, grpcPort, grpcServiceName = 'grpc') {
  const port = Number(grpcPort || vpnConfig?.grpc_port || 8444);
  const actualUuid = uuid || vpnConfig?.uuid || '';
  const fp = vpnConfig?.fp || 'chrome';
  const sni = vpnConfig?.sni || '';
  const pbk = vpnConfig?.public_key || '';
  const sid = vpnConfig?.short_id || '';
  const svc = grpcServiceName || vpnConfig?.grpc_service_name || 'grpc';
  const tag = displayTag || `${vpnConfig?.tag || 'GCP-Node'}-H2`;
  return `vless://${encodeURIComponent(actualUuid)}@${formatUriHost(ip)}:${port}?encryption=none&security=reality&sni=${encodeURIComponent(sni)}&fp=${encodeURIComponent(fp)}&pbk=${encodeURIComponent(pbk)}&sid=${encodeURIComponent(sid)}&type=grpc&serviceName=${encodeURIComponent(svc)}&mode=gun#${encodeURIComponent(tag)}`;
}

export function buildHysteria2Uri(vpnConfig, ip, displayTag) {
  const port = Number(vpnConfig?.hy2_port || 28443);
  const pass = vpnConfig?.hy2_password || '';
  const sni = vpnConfig?.hy2_sni || 'www.bing.com';
  const obfs = vpnConfig?.hy2_obfs || '';
  const obfsPass = vpnConfig?.hy2_obfs_password || '';
  const tag = displayTag || `${vpnConfig?.tag || 'Node'}-Hy2`;
  const params = new URLSearchParams({ sni, insecure: '1' });
  if (obfs) {
    params.set('obfs', obfs);
    if (obfsPass) params.set('obfs-password', obfsPass);
  }
  return `hysteria2://${encodeURIComponent(pass)}@${formatUriHost(ip)}:${port}/?${params.toString()}#${encodeURIComponent(tag)}`;
}

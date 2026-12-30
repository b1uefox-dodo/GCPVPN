import { checkSubRateLimit, json } from './auth.js';
import {
  getUserBySubToken,
  getUserSubscriptionSnapshot,
  listNodes,
  syncEnvNodesToDb,
  updateNodeGcpState,
} from './db.js';
import { buildHysteria2Uri, buildVlessGrpcUri, buildVlessUri, fetchInstanceState, getCycleKey, resolveNodes } from './gcp.js';

function encodeUtf8Base64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function yamlStr(value) {
  return JSON.stringify(String(value ?? ''));
}

const CLAUDE_DOMAIN_SUFFIXES = ['claude.ai', 'anthropic.com', 'claudeusercontent.com', 'clau.de'];

function sortIpfoxyProxyNames(names) {
  const rank = (name) => {
    const isAws = /^AWS/i.test(name) ? 0 : 1;
    const isSg = /新加坡|SG/i.test(name) ? 0 : 1;
    const isV6 = /-v6$/i.test(name) ? 0 : 1;
    const isHy2 = /-Hy2(?:-v6)?$/i.test(name) ? 0 : 1;
    return isAws * 8 + isSg * 4 + isV6 * 2 + isHy2;
  };
  return [...names].sort((a, b) => rank(a) - rank(b));
}

function renderClashYaml(entries) {
  const lines = [
    'mixed-port: 7890',
    'allow-lan: false',
    'mode: rule',
    'log-level: info',
    'ipv6: true',
    'proxies:',
  ];

  const generalProxyNames = [];
  const ipfoxyProxyNames = [];
  for (const { dbNode, envNode, ip, uuid } of entries) {
    const vpn = envNode.vpn;
    const baseName = dbNode.tag || envNode.tag || dbNode.name || dbNode.id;
    const isIpfoxy = envNode.role === 'ipfoxy';
    const targetList = isIpfoxy ? ipfoxyProxyNames : generalProxyNames;
    const appendClashHost = (hostIp, suffix) => {
      const isV6Host = String(hostIp || '').includes(':');
      const vlessName = isIpfoxy ? `${baseName}-Vision${suffix}` : `${baseName}${suffix}`;
      targetList.push(vlessName);
      lines.push(`  - name: ${yamlStr(vlessName)}`);
      lines.push('    type: vless');
      lines.push(`    server: ${yamlStr(hostIp)}`);
      lines.push(`    port: ${Number(vpn.port || 8443)}`);
      if (isV6Host) lines.push('    ip-version: ipv6');
      lines.push(`    uuid: ${yamlStr(uuid)}`);
      lines.push('    network: tcp');
      lines.push('    tls: true');
      lines.push('    udp: true');
      lines.push(`    flow: ${yamlStr(vpn.flow || 'xtls-rprx-vision')}`);
      lines.push(`    servername: ${yamlStr(vpn.sni || '')}`);
      lines.push(`    client-fingerprint: ${yamlStr(vpn.fp || 'chrome')}`);
      lines.push('    reality-opts:');
      lines.push(`      public-key: ${yamlStr(vpn.public_key || '')}`);
      lines.push(`      short-id: ${yamlStr(vpn.short_id || '')}`);

      if (vpn.hy2_port && vpn.hy2_password) {
        const hy2Name = `${baseName}-Hy2${suffix}`;
        targetList.push(hy2Name);
        lines.push(`  - name: ${yamlStr(hy2Name)}`);
        lines.push('    type: hysteria2');
        lines.push(`    server: ${yamlStr(hostIp)}`);
        lines.push(`    port: ${Number(vpn.hy2_port)}`);
        if (isV6Host) lines.push('    ip-version: ipv6');
        lines.push(`    password: ${yamlStr(vpn.hy2_password)}`);
        if (vpn.hy2_up) lines.push(`    up: ${yamlStr(vpn.hy2_up)}`);
        if (vpn.hy2_down) lines.push(`    down: ${yamlStr(vpn.hy2_down)}`);
        if (vpn.hy2_obfs) {
          lines.push(`    obfs: ${yamlStr(vpn.hy2_obfs)}`);
          if (vpn.hy2_obfs_password) {
            lines.push(`    obfs-password: ${yamlStr(vpn.hy2_obfs_password)}`);
          }
        }
        lines.push(`    sni: ${yamlStr(vpn.hy2_sni || 'www.bing.com')}`);
        lines.push('    skip-cert-verify: true');
      }

      if (!isIpfoxy && envNode.grpcPort) {
        const h2Name = `${baseName}-H2${suffix}`;
        targetList.push(h2Name);
        lines.push(`  - name: ${yamlStr(h2Name)}`);
        lines.push('    type: vless');
        lines.push(`    server: ${yamlStr(hostIp)}`);
        lines.push(`    port: ${Number(envNode.grpcPort)}`);
        lines.push(`    uuid: ${yamlStr(uuid)}`);
        lines.push('    network: grpc');
        lines.push('    tls: true');
        lines.push('    udp: true');
        lines.push(`    servername: ${yamlStr(vpn.sni || '')}`);
        lines.push(`    client-fingerprint: ${yamlStr(vpn.fp || 'chrome')}`);
        lines.push('    reality-opts:');
        lines.push(`      public-key: ${yamlStr(vpn.public_key || '')}`);
        lines.push(`      short-id: ${yamlStr(vpn.short_id || '')}`);
        lines.push('    grpc-opts:');
        lines.push(`      grpc-service-name: ${yamlStr(envNode.grpcServiceName || 'grpc')}`);
      }
    };

    appendClashHost(ip, '');
    if (envNode.staticIpv6) {
      appendClashHost(envNode.staticIpv6, '-v6');
    }
  }

  const orderedIpfoxyNames = sortIpfoxyProxyNames(ipfoxyProxyNames);
  const hasGeneral = generalProxyNames.length > 0;
  const hasIpfoxy = orderedIpfoxyNames.length > 0;

  if (hasGeneral && hasIpfoxy) {
    lines.push('proxy-groups:');
    lines.push('  - name: "PROXY"');
    lines.push('    type: select');
    lines.push('    proxies:');
    lines.push('      - "AUTO"');
    for (const name of generalProxyNames) lines.push(`      - ${yamlStr(name)}`);
    lines.push('  - name: "CLAUDE"');
    lines.push('    type: select');
    lines.push('    proxies:');
    lines.push('      - "CLAUDE-AUTO"');
    for (const name of orderedIpfoxyNames) lines.push(`      - ${yamlStr(name)}`);
    lines.push('  - name: "CLAUDE-AUTO"');
    lines.push('    type: fallback');
    lines.push('    url: "http://cp.cloudflare.com/generate_204"');
    lines.push('    interval: 120');
    lines.push('    proxies:');
    for (const name of orderedIpfoxyNames) lines.push(`      - ${yamlStr(name)}`);
    lines.push('  - name: "AUTO"');
    lines.push('    type: url-test');
    lines.push('    url: "https://www.gstatic.com/generate_204"');
    lines.push('    interval: 300');
    lines.push('    tolerance: 50');
    lines.push('    proxies:');
    for (const name of generalProxyNames) lines.push(`      - ${yamlStr(name)}`);
  } else if (hasGeneral) {
    lines.push('proxy-groups:');
    lines.push('  - name: "PROXY"');
    lines.push('    type: select');
    lines.push('    proxies:');
    lines.push('      - "AUTO"');
    for (const name of generalProxyNames) lines.push(`      - ${yamlStr(name)}`);
    lines.push('  - name: "AUTO"');
    lines.push('    type: url-test');
    lines.push('    url: "https://www.gstatic.com/generate_204"');
    lines.push('    interval: 300');
    lines.push('    tolerance: 50');
    lines.push('    proxies:');
    for (const name of generalProxyNames) lines.push(`      - ${yamlStr(name)}`);
  } else if (hasIpfoxy) {
    lines.push('proxy-groups:');
    lines.push('  - name: "PROXY"');
    lines.push('    type: select');
    lines.push('    proxies:');
    lines.push('      - "IPFOXY-AUTO"');
    for (const name of orderedIpfoxyNames) lines.push(`      - ${yamlStr(name)}`);
    lines.push('  - name: "IPFOXY-AUTO"');
    lines.push('    type: fallback');
    lines.push('    url: "http://cp.cloudflare.com/generate_204"');
    lines.push('    interval: 120');
    lines.push('    proxies:');
    for (const name of orderedIpfoxyNames) lines.push(`      - ${yamlStr(name)}`);
    lines.push('  - name: "CLAUDE"');
    lines.push('    type: select');
    lines.push('    proxies:');
    lines.push('      - "PROXY"');
    for (const name of orderedIpfoxyNames) lines.push(`      - ${yamlStr(name)}`);
  } else {
    lines.push('proxy-groups:');
    lines.push('  - name: "PROXY"');
    lines.push('    type: select');
    lines.push('    proxies:');
    lines.push('      - "DIRECT"');
  }

  lines.push('rules:');
  lines.push('  - GEOSITE,private,DIRECT');
  lines.push('  - GEOIP,LAN,DIRECT,no-resolve');
  if (hasIpfoxy) {
    for (const dom of CLAUDE_DOMAIN_SUFFIXES) {
      lines.push(`  - DOMAIN-SUFFIX,${dom},CLAUDE`);
    }
  }
  if (hasGeneral || !hasIpfoxy) {
    lines.push('  - GEOSITE,cn,DIRECT');
    lines.push('  - GEOIP,LAN,DIRECT');
    lines.push('  - GEOIP,CN,DIRECT');
    lines.push('  - AND,((NETWORK,UDP),(DST-PORT,443)),REJECT');
  }
  lines.push('  - MATCH,PROXY');

  return `${lines.join('\n')}\n`;
}

function shouldRefreshNodeFromGcp(dbNode, envNode, now) {
  if (!envNode?.sa || !envNode.project || !envNode.vm) return false;
  if (Number(dbNode.enabled) !== 1) return false;

  const lastHeartbeat = Number(dbNode.agent_last_seen_at || 0);
  const lastGcpSync = Number(dbNode.gcp_synced_at || 0);
  const freshest = Math.max(lastHeartbeat, lastGcpSync);

  if (dbNode.status === 'RUNNING' && (!dbNode.current_ip || freshest < now - 450)) {
    return true;
  }
  if (dbNode.status !== 'RUNNING' && lastGcpSync < now - 90 && lastHeartbeat < now - 90) {
    return true;
  }
  return false;
}

export async function handleSubscription(req, env, url, rawToken) {
  if (!env.DB) return json({ error: '服务未配置数据库' }, 503);
  const allowed = await checkSubRateLimit(req, env);
  if (!allowed) {
    return new Response('Too Many Requests', { status: 429, headers: { 'cache-control': 'no-store' } });
  }

  const token = (rawToken || '').trim();
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
    return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
  }

  const now = Math.floor(Date.now() / 1000);
  const user = await getUserBySubToken(env.DB, token);
  if (!user || Number(user.enabled) !== 1) {
    return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
  }
  if (user.expire_at !== null && user.expire_at !== undefined && Number(user.expire_at) <= now) {
    return new Response('Subscription Expired', { status: 404, headers: { 'cache-control': 'no-store' } });
  }

  const envNodes = resolveNodes(env);
  const envNodeMap = new Map(envNodes.map((n) => [n.id, n]));
  const defaultDisabledIds = new Set(envNodes.filter((n) => n.defaultEnabled === false).map((n) => n.id));
  let dbNodes = await listNodes(env.DB);
  const dbNodeIds = new Set(dbNodes.map((n) => n.id));
  if (envNodes.some((n) => !dbNodeIds.has(n.id))) {
    await syncEnvNodesToDb(env.DB, envNodes, now);
    dbNodes = await listNodes(env.DB);
  }

  const staleNodes = dbNodes.filter((dbNode) => shouldRefreshNodeFromGcp(dbNode, envNodeMap.get(dbNode.id), now));
  if (staleNodes.length > 0) {
    await Promise.all(
      staleNodes.map(async (dbNode) => {
        const envNode = envNodeMap.get(dbNode.id);
        try {
          const state = await fetchInstanceState(envNode);
          await updateNodeGcpState(env.DB, dbNode.id, state, now);
        } catch (err) {
          console.error(
            JSON.stringify({
              message: 'sub gcp reconcile failed',
              node_id: dbNode.id,
              error: err?.message || String(err),
            }),
          );
        }
      }),
    );
    dbNodes = await listNodes(env.DB);
  }

  const dbNodeMap = new Map(dbNodes.map((n) => [n.id, n]));
  const cycleKey = getCycleKey(env.BILLING_TIMEZONE);
  const snapshot = await getUserSubscriptionSnapshot(env.DB, user.id, dbNodes, cycleKey, defaultDisabledIds);

  const deliverable = [];
  for (const item of snapshot.eligibleNodes) {
    const dbNode = item.node;
    const envNode = envNodeMap.get(dbNode.id);
    if (!envNode?.vpn) continue;

    let effectiveStatus = dbNode.status;
    let effectiveIp = dbNode.current_ip;
    if (envNode.staticIp) {
      effectiveStatus = 'RUNNING';
      effectiveIp = envNode.staticIp;
    } else if (envNode.ipFromNode) {
      const parent = dbNodeMap.get(envNode.ipFromNode);
      effectiveStatus = parent?.status || 'UNKNOWN';
      effectiveIp = parent?.current_ip || null;
    }

    if (
      Number(dbNode.enabled) === 1 &&
      effectiveStatus === 'RUNNING' &&
      effectiveIp &&
      item.qEnabled &&
      !item.exceeded
    ) {
      const effectiveUuid = envNode.vpn.static_auth || envNode.role === 'ipfoxy' ? envNode.vpn.uuid || user.uuid : user.uuid;
      deliverable.push({ dbNode, envNode, ip: effectiveIp, uuid: effectiveUuid });
    }
  }

  const formatParam = (url.searchParams.get('format') || '').toLowerCase();
  const ua = req.headers.get('user-agent') || '';
  let format = 'v2ray';
  if (formatParam === 'clash' || formatParam === 'mihomo' || formatParam === 'yaml') {
    format = 'clash';
  } else if (formatParam === 'raw') {
    format = 'raw';
  } else if (formatParam === 'v2ray' || formatParam === 'base64') {
    format = 'v2ray';
  } else if (/clash|mihomo|stash|meta|karing/i.test(ua)) {
    format = 'clash';
  }

  const userinfoParts = [
    `upload=${snapshot.upload}`,
    `download=${snapshot.download}`,
    `total=${snapshot.total}`,
  ];
  if (user.expire_at !== null && user.expire_at !== undefined) {
    userinfoParts.push(`expire=${Math.floor(Number(user.expire_at))}`);
  }

  const profileName = (env.PROFILE_NAME || 'GCP-Nodes').trim() || 'GCP-Nodes';
  const ext = format === 'clash' ? 'yaml' : 'txt';
  const encodedFilename = encodeURIComponent(`${profileName}-${user.name}.${ext}`);

  const headers = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'subscription-userinfo': userinfoParts.join('; '),
    'profile-update-interval': '1',
    'content-disposition': `attachment; filename="${profileName}.${ext}"; filename*=UTF-8''${encodedFilename}`,
  };

  if (format === 'clash') {
    return new Response(renderClashYaml(deliverable), {
      status: 200,
      headers: {
        ...headers,
        'content-type': 'text/yaml; charset=utf-8',
      },
    });
  }

  const uris = [];
  for (const { dbNode, envNode, ip, uuid } of deliverable) {
    const baseTag = dbNode.tag || envNode.tag || dbNode.name;
    const isIpfoxy = envNode.role === 'ipfoxy';
    const appendUris = (hostIp, suffix) => {
      const vlessTag = isIpfoxy ? `${baseTag}-Vision${suffix}` : `${baseTag}${suffix}`;
      uris.push(buildVlessUri(envNode.vpn, hostIp, uuid, vlessTag));
      if (envNode.vpn.hy2_port && envNode.vpn.hy2_password) {
        uris.push(buildHysteria2Uri(envNode.vpn, hostIp, `${baseTag}-Hy2${suffix}`));
      }
      if (!isIpfoxy && envNode.grpcPort) {
        uris.push(
          buildVlessGrpcUri(
            envNode.vpn,
            hostIp,
            uuid,
            `${baseTag}-H2${suffix}`,
            envNode.grpcPort,
            envNode.grpcServiceName,
          ),
        );
      }
    };
    appendUris(ip, '');
    if (envNode.staticIpv6) {
      appendUris(envNode.staticIpv6, '-v6');
    }
  }
  const rawBody = uris.join('\n');

  if (format === 'raw') {
    return new Response(rawBody ? `${rawBody}\n` : '', {
      status: 200,
      headers: {
        ...headers,
        'content-type': 'text/plain; charset=utf-8',
      },
    });
  }

  return new Response(encodeUtf8Base64(rawBody), {
    status: 200,
    headers: {
      ...headers,
      'content-type': 'text/plain; charset=utf-8',
    },
  });
}

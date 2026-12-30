import { handleAgentOffline, handleAgentSync } from './agent.js';
import {
  SECURITY_HEADERS,
  checkCsrf,
  handleLoginPost,
  handleLogoutPost,
  json,
  randomBase64url,
  readBoundedJson,
  sha256Hex,
  verifyAdminSession,
} from './auth.js';
import {
  createUser,
  deleteUser,
  getActiveUserCountsByNode,
  getNode,
  getUserById,
  listAuditLogs,
  listNodes,
  listUsersWithMatrix,
  resetUserCredentials,
  setNodeAgentTokenHash,
  syncEnvNodesToDb,
  updateNodeGcpState,
  updateNodeSettings,
  updateUser,
  upsertUserQuotas,
  writeAuditLog,
} from './db.js';
import {
  buildVlessUri,
  fetchInstanceState,
  fetchNodeLiveStatus,
  getCycleKey,
  performNodeAction,
  resolveNodes,
} from './gcp.js';
import { handleSubscription } from './sub.js';
import { CONSOLE_PAGE, LOGIN_PAGE } from './ui.js';

function mergeNodeView(dbNode, envNode, activeUserCount, live = null) {
  return {
    id: dbNode.id,
    name: dbNode.name,
    project: dbNode.project,
    zone: dbNode.zone,
    vm: dbNode.vm,
    region: dbNode.region,
    tag: dbNode.tag,
    limit_gib: Number(dbNode.limit_gib || 550),
    limitGiB: Number(dbNode.limit_gib || 550),
    enabled: Number(dbNode.enabled) === 1,
    role: envNode?.role || 'general',
    default_enabled: envNode?.defaultEnabled !== false,
    static_ip: envNode?.staticIp || null,
    ip_from_node: envNode?.ipFromNode || null,
    configured: Boolean(envNode?.sa && envNode?.project && envNode?.vm),
    hasVpnConfig: Boolean(envNode?.vpn),
    has_agent_token: Boolean(dbNode.agent_token_hash),
    status: live?.status ?? dbNode.status ?? 'UNKNOWN',
    ip: live?.ip !== undefined ? live.ip : dbNode.current_ip || null,
    machine: live?.machine ?? dbNode.machine_type ?? null,
    gcp_egress_bytes: live?.traffic?.bytes ?? dbNode.gcp_egress_bytes ?? null,
    gcp_egress_cycle: live?.traffic?.cycle ?? dbNode.gcp_egress_cycle ?? null,
    gcp_synced_at: dbNode.gcp_synced_at ?? null,
    local_tx_bytes: dbNode.local_tx_bytes ?? null,
    local_tx_cycle: dbNode.local_tx_cycle ?? null,
    agent_last_seen_at: dbNode.agent_last_seen_at ?? null,
    agent_xray_version: dbNode.agent_xray_version ?? null,
    active_user_count: activeUserCount ?? 0,
    traffic: live?.traffic || null,
    trafficError: live?.trafficError || null,
    error: live?.error || null,
  };
}

async function handleAdminApi(req, env, url) {
  if (!env.DB) return json({ error: 'D1 数据库未绑定' }, 503);

  const now = Math.floor(Date.now() / 1000);
  const envNodes = resolveNodes(env);
  const envNodeMap = new Map(envNodes.map((n) => [n.id, n]));
  const defaultDisabledIds = new Set(envNodes.filter((n) => n.defaultEnabled === false).map((n) => n.id));
  await syncEnvNodesToDb(env.DB, envNodes, now);
  const cycleKey = getCycleKey(env.BILLING_TIMEZONE);
  const clientIp = req.headers.get('cf-connecting-ip') || null;

  if (url.pathname === '/api/nodes' && req.method === 'GET') {
    const dbNodes = await listNodes(env.DB);
    const counts = await getActiveUserCountsByNode(env.DB, dbNodes, cycleKey, now, defaultDisabledIds);
    return json({
      cycle_key: cycleKey,
      nodes: dbNodes.map((dn) => mergeNodeView(dn, envNodeMap.get(dn.id), counts[dn.id])),
    });
  }

  if (url.pathname === '/api/status' && req.method === 'GET') {
    const dbNodes = await listNodes(env.DB);
    const dbNodeMap = new Map(dbNodes.map((n) => [n.id, n]));
    const counts = await getActiveUserCountsByNode(env.DB, dbNodes, cycleKey, now, defaultDisabledIds);
    const targetId = url.searchParams.get('node');

    if (targetId) {
      const dbNode = dbNodes.find((n) => n.id === targetId);
      if (!dbNode) return json({ error: '未找到指定节点' }, 404);
      const envNode = envNodeMap.get(targetId);
      if (envNode?.staticIp) {
        return json(mergeNodeView(dbNode, envNode, counts[dbNode.id], { status: 'RUNNING', ip: envNode.staticIp, machine: 'lightsail' }));
      }
      if (envNode?.ipFromNode) {
        const parent = dbNodeMap.get(envNode.ipFromNode);
        return json(
          mergeNodeView(dbNode, envNode, counts[dbNode.id], {
            status: parent?.status || 'UNKNOWN',
            ip: parent?.current_ip || null,
            machine: parent?.machine_type || null,
          }),
        );
      }
      if (!envNode?.sa) return json({ error: '尚未连接 Google Cloud' }, 503);
      const live = await fetchNodeLiveStatus(envNode);
      if (!live.error) {
        await updateNodeGcpState(env.DB, dbNode.id, live, now);
      }
      const updated = await getNode(env.DB, dbNode.id);
      return json(mergeNodeView(updated, envNode, counts[dbNode.id], live));
    }

    const results = await Promise.all(
      dbNodes.map(async (dbNode) => {
        const envNode = envNodeMap.get(dbNode.id);
        if (envNode?.staticIp) {
          return mergeNodeView(dbNode, envNode, counts[dbNode.id], { status: 'RUNNING', ip: envNode.staticIp, machine: 'lightsail' });
        }
        if (envNode?.ipFromNode) {
          const parent = dbNodeMap.get(envNode.ipFromNode);
          return mergeNodeView(dbNode, envNode, counts[dbNode.id], {
            status: parent?.status || 'UNKNOWN',
            ip: parent?.current_ip || null,
            machine: parent?.machine_type || null,
          });
        }
        if (!envNode?.sa) {
          return mergeNodeView(dbNode, envNode, counts[dbNode.id], { error: '尚未连接 Google Cloud' });
        }
        try {
          const live = await fetchNodeLiveStatus(envNode);
          if (!live.error) {
            await updateNodeGcpState(env.DB, dbNode.id, live, now);
          }
          const latest = await getNode(env.DB, dbNode.id);
          return mergeNodeView(latest || dbNode, envNode, counts[dbNode.id], live);
        } catch (err) {
          return mergeNodeView(dbNode, envNode, counts[dbNode.id], { error: err?.message || '读取失败' });
        }
      }),
    );

    const first = results[0] || {};
    return json({ ...first, cycle_key: cycleKey, nodes: results });
  }

  if (url.pathname === '/api/action' && req.method === 'POST') {
    const csrfErr = checkCsrf(req, url);
    if (csrfErr) return csrfErr;
    const parsed = await readBoundedJson(req, 4096);
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

    const nodeId = parsed.data?.node;
    const action = parsed.data?.action;
    const dbNode = nodeId ? await getNode(env.DB, nodeId) : (await listNodes(env.DB))[0];
    if (!dbNode) return json({ error: '未找到指定节点' }, 404);
    const envNode = envNodeMap.get(dbNode.id);
    if (!envNode?.sa) return json({ error: '尚未连接 Google Cloud' }, 503);

    try {
      const res = await performNodeAction(envNode, action);
      await env.DB.prepare('UPDATE nodes SET status = ?, updated_at = ? WHERE id = ?')
        .bind(res.nextExpectedStatus, now, dbNode.id)
        .run();
      await writeAuditLog(env.DB, {
        actor: 'admin',
        action: `node_${action}`,
        target: dbNode.id,
        detail: { operation: res.operation },
        ip: clientIp,
        now,
      });
      return json({
        id: dbNode.id,
        operation: res.operation,
        message: '操作已提交，状态更新可能需要一些时间。',
      });
    } catch (err) {
      return json({ error: err?.message || '操作失败' }, err?.statusCode || 500);
    }
  }

  if (url.pathname === '/api/config' && req.method === 'GET') {
    const dbNodes = await listNodes(env.DB);
    const nodeId = url.searchParams.get('node');
    const dbNode = nodeId ? dbNodes.find((n) => n.id === nodeId) : dbNodes[0];
    if (!dbNode) return json({ error: '未找到指定节点' }, 404);
    const envNode = envNodeMap.get(dbNode.id);
    if (!envNode?.sa) return json({ error: '尚未连接 Google Cloud' }, 503);
    if (!envNode?.vpn) return json({ error: '客户端配置尚未连接' }, 503);
    const state = await fetchInstanceState(envNode);
    await updateNodeGcpState(env.DB, dbNode.id, state, now);
    if (!state.ip) return json({ error: '实例没有公网 IP，请先启动' }, 409);
    return json({
      id: dbNode.id,
      ip: state.ip,
      link: buildVlessUri(envNode.vpn, state.ip, envNode.vpn.uuid, dbNode.tag || envNode.tag),
    });
  }

  const nodePatchMatch = url.pathname.match(/^\/api\/nodes\/([A-Za-z0-9_-]+)$/);
  if (nodePatchMatch && req.method === 'PATCH') {
    const csrfErr = checkCsrf(req, url);
    if (csrfErr) return csrfErr;
    const nodeId = nodePatchMatch[1];
    const dbNode = await getNode(env.DB, nodeId);
    if (!dbNode) return json({ error: '未找到指定节点' }, 404);
    const parsed = await readBoundedJson(req, 4096);
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

    const updated = await updateNodeSettings(env.DB, nodeId, parsed.data || {}, now);
    await writeAuditLog(env.DB, {
      actor: 'admin',
      action: 'node_update',
      target: nodeId,
      detail: parsed.data,
      ip: clientIp,
      now,
    });
    return json({ node: updated });
  }

  const nodeTokenMatch = url.pathname.match(/^\/api\/nodes\/([A-Za-z0-9_-]+)\/token$/);
  if (nodeTokenMatch && req.method === 'POST') {
    const csrfErr = checkCsrf(req, url);
    if (csrfErr) return csrfErr;
    const nodeId = nodeTokenMatch[1];
    const dbNode = await getNode(env.DB, nodeId);
    if (!dbNode) return json({ error: '未找到指定节点' }, 404);

    const rawToken = randomBase64url(32);
    const hash = await sha256Hex(rawToken);
    await setNodeAgentTokenHash(env.DB, nodeId, hash, now);
    await writeAuditLog(env.DB, {
      actor: 'admin',
      action: 'node_token_rotated',
      target: nodeId,
      ip: clientIp,
      now,
    });

    const installCmd = `sudo bash install-agent.sh --url "${url.origin}" --node-id "${nodeId}" --token "${rawToken}"`;
    return json({
      node_id: nodeId,
      token: rawToken,
      install_command: installCmd,
    });
  }

  if (url.pathname === '/api/users' && req.method === 'GET') {
    const reqCycle = url.searchParams.get('cycle');
    const targetCycle = reqCycle && /^\d{4}-\d{2}$/.test(reqCycle) ? reqCycle : cycleKey;
    const dbNodes = await listNodes(env.DB);
    const users = await listUsersWithMatrix(env.DB, dbNodes, targetCycle, now, defaultDisabledIds);
    return json({ cycle_key: targetCycle, nodes: dbNodes, users });
  }

  if (url.pathname === '/api/users' && req.method === 'POST') {
    const csrfErr = checkCsrf(req, url);
    if (csrfErr) return csrfErr;
    const parsed = await readBoundedJson(req, 16384);
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

    const dbNodes = await listNodes(env.DB);
    try {
      const created = await createUser(
        env.DB,
        parsed.data || {},
        dbNodes.map((n) => n.id),
        now,
        defaultDisabledIds,
      );
      await writeAuditLog(env.DB, {
        actor: 'admin',
        action: 'user_create',
        target: created.id,
        detail: { name: created.name },
        ip: clientIp,
        now,
      });
      return json({ user: created }, 201);
    } catch (err) {
      return json({ error: err?.message || '创建用户失败' }, err?.statusCode || 500);
    }
  }

  const userMatch = url.pathname.match(/^\/api\/users\/([A-Za-z0-9_-]+)$/);
  if (userMatch && req.method === 'PATCH') {
    const csrfErr = checkCsrf(req, url);
    if (csrfErr) return csrfErr;
    const userId = userMatch[1];
    const parsed = await readBoundedJson(req, 8192);
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

    try {
      const updated = await updateUser(env.DB, userId, parsed.data || {}, now);
      if (!updated) return json({ error: '用户不存在' }, 404);
      await writeAuditLog(env.DB, {
        actor: 'admin',
        action: 'user_update',
        target: userId,
        detail: parsed.data,
        ip: clientIp,
        now,
      });
      return json({ user: updated });
    } catch (err) {
      return json({ error: err?.message || '更新失败' }, err?.statusCode || 500);
    }
  }

  if (userMatch && req.method === 'DELETE') {
    const csrfErr = checkCsrf(req, url, { allowEmptyBody: true });
    if (csrfErr) return csrfErr;
    const userId = userMatch[1];
    const existing = await getUserById(env.DB, userId);
    if (!existing) return json({ error: '用户不存在' }, 404);
    await deleteUser(env.DB, userId);
    await writeAuditLog(env.DB, {
      actor: 'admin',
      action: 'user_delete',
      target: userId,
      detail: { name: existing.name },
      ip: clientIp,
      now,
    });
    return json({ ok: true });
  }

  const userResetMatch = url.pathname.match(/^\/api\/users\/([A-Za-z0-9_-]+)\/reset$/);
  if (userResetMatch && req.method === 'POST') {
    const csrfErr = checkCsrf(req, url);
    if (csrfErr) return csrfErr;
    const userId = userResetMatch[1];
    const parsed = await readBoundedJson(req, 2048);
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

    const resetUuid = Boolean(parsed.data?.reset_uuid);
    const resetToken = Boolean(parsed.data?.reset_token);
    if (!resetUuid && !resetToken) {
      return json({ error: '请至少选择重置 UUID 或订阅 Token' }, 400);
    }

    const updated = await resetUserCredentials(env.DB, userId, { resetUuid, resetToken }, now);
    if (!updated) return json({ error: '用户不存在' }, 404);
    await writeAuditLog(env.DB, {
      actor: 'admin',
      action: 'user_reset_credentials',
      target: userId,
      detail: { reset_uuid: resetUuid, reset_token: resetToken },
      ip: clientIp,
      now,
    });
    return json({ user: updated });
  }

  const userQuotasMatch = url.pathname.match(/^\/api\/users\/([A-Za-z0-9_-]+)\/quotas$/);
  if (userQuotasMatch && req.method === 'PUT') {
    const csrfErr = checkCsrf(req, url);
    if (csrfErr) return csrfErr;
    const userId = userQuotasMatch[1];
    const existing = await getUserById(env.DB, userId);
    if (!existing) return json({ error: '用户不存在' }, 404);
    const parsed = await readBoundedJson(req, 8192);
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

    const dbNodes = await listNodes(env.DB);
    await upsertUserQuotas(
      env.DB,
      userId,
      parsed.data?.quotas,
      dbNodes.map((n) => n.id),
      now,
    );
    await writeAuditLog(env.DB, {
      actor: 'admin',
      action: 'user_quotas_update',
      target: userId,
      detail: { count: Array.isArray(parsed.data?.quotas) ? parsed.data.quotas.length : 0 },
      ip: clientIp,
      now,
    });
    return json({ ok: true });
  }

  const userLinksMatch = url.pathname.match(/^\/api\/users\/([A-Za-z0-9_-]+)\/links$/);
  if (userLinksMatch && req.method === 'GET') {
    const userId = userLinksMatch[1];
    const user = await getUserById(env.DB, userId);
    if (!user) return json({ error: '用户不存在' }, 404);
    const dbNodes = await listNodes(env.DB);
    const links = dbNodes
      .filter((dn) => Number(dn.enabled) === 1 && dn.status === 'RUNNING' && dn.current_ip && envNodeMap.get(dn.id)?.vpn)
      .map((dn) => {
        const envNode = envNodeMap.get(dn.id);
        return {
          node_id: dn.id,
          name: dn.name,
          ip: dn.current_ip,
          link: buildVlessUri(envNode.vpn, dn.current_ip, user.uuid, dn.tag || envNode.tag || dn.name),
        };
      });
    return json({ user_id: user.id, links });
  }

  if (url.pathname === '/api/audit' && req.method === 'GET') {
    const logs = await listAuditLogs(env.DB, Number(url.searchParams.get('limit') || 50));
    return json({ logs });
  }

  return json({ error: '未找到' }, 404);
}

async function route(req, env) {
  const url = new URL(req.url);

  if (url.pathname === '/login' && req.method === 'GET') {
    return new Response(LOGIN_PAGE, {
      headers: {
        ...SECURITY_HEADERS,
        'content-type': 'text/html; charset=utf-8',
      },
    });
  }

  if (url.pathname === '/login' && req.method === 'POST') {
    return handleLoginPost(req, env, url);
  }

  if (url.pathname === '/logout' && req.method === 'POST') {
    return handleLogoutPost(req, url);
  }

  if (url.pathname.startsWith('/sub/') && req.method === 'GET') {
    const rawToken = url.pathname.slice('/sub/'.length);
    return handleSubscription(req, env, url, rawToken);
  }

  if (url.pathname === '/api/agent/sync' && req.method === 'POST') {
    return handleAgentSync(req, env);
  }

  if (url.pathname === '/api/agent/offline' && req.method === 'POST') {
    return handleAgentOffline(req, env);
  }

  if (!(await verifyAdminSession(req, env))) {
    if (url.pathname.startsWith('/api/')) {
      return json({ error: '请先登录控制台' }, 401);
    }
    return Response.redirect(new URL('/login', url), 302);
  }

  if (url.pathname === '/' && req.method === 'GET') {
    return new Response(CONSOLE_PAGE, {
      headers: {
        ...SECURITY_HEADERS,
        'content-type': 'text/html; charset=utf-8',
      },
    });
  }

  return handleAdminApi(req, env, url);
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx);
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'unhandled worker error',
          path: (() => {
            try {
              return new URL(req.url).pathname;
            } catch {
              return 'unknown';
            }
          })(),
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return json({ error: '服务暂不可用' }, 503);
    }
  },
};

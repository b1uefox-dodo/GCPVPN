import { authenticateNodeAgent, json, readBoundedJson } from './auth.js';
import {
  getAllowedUsersForNode,
  getNode,
  recordAgentSyncBatch,
  syncEnvNodesToDb,
  updateNodeOffline,
  writeAuditLog,
} from './db.js';
import { getCycleKey, resolveNodes } from './gcp.js';

function isValidIpv4OrV6(ip) {
  if (typeof ip !== 'string') return false;
  const trimmed = ip.trim();
  if (!trimmed || trimmed.length > 64) return false;
  return /^[0-9a-fA-F:.]+$/.test(trimmed);
}

export async function handleAgentSync(req, env) {
  if (!env.DB) return json({ error: 'D1 数据库未绑定' }, 503);
  const parsed = await readBoundedJson(req, 65536);
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

  const body = parsed.data && typeof parsed.data === 'object' ? parsed.data : {};
  const nodeId = (req.headers.get('x-node-id') || body.node_id || '').trim();
  if (!nodeId) return json({ error: '缺少 node_id' }, 400);

  const now = Math.floor(Date.now() / 1000);
  let dbNode = await getNode(env.DB, nodeId);
  if (!dbNode) {
    await syncEnvNodesToDb(env.DB, resolveNodes(env), now);
    dbNode = await getNode(env.DB, nodeId);
  }
  if (!dbNode) return json({ error: '节点不存在' }, 404);

  const authed = await authenticateNodeAgent(req, dbNode);
  if (!authed) return json({ error: '节点认证失败' }, 401);

  const cycleKey = getCycleKey(env.BILLING_TIMEZONE);
  const reportedIp = isValidIpv4OrV6(body.ip) ? body.ip.trim() : null;
  const localTxBytes =
    body.local_tx_bytes !== undefined && body.local_tx_bytes !== null && Number.isFinite(Number(body.local_tx_bytes))
      ? Math.max(0, Math.floor(Number(body.local_tx_bytes)))
      : null;
  const localTxCycle = typeof body.local_tx_cycle === 'string' ? body.local_tx_cycle.slice(0, 16) : null;
  const xrayVersion = typeof body.xray_version === 'string' ? body.xray_version.slice(0, 80) : null;
  const deltas = Array.isArray(body.deltas) ? body.deltas : [];
  const batchId = typeof body.batch_id === 'string' && body.batch_id.trim() ? body.batch_id.trim() : null;

  const result = await recordAgentSyncBatch(env.DB, {
    nodeId,
    dbNode,
    batchId,
    cycleKey,
    ip: reportedIp,
    localTxBytes,
    localTxCycle,
    xrayVersion,
    deltas,
    now,
  });

  const allowedUsers =
    Number(dbNode.enabled) === 1 ? await getAllowedUsersForNode(env.DB, nodeId, cycleKey, now) : [];

  const syncIntervalSec = Math.max(15, Number(env.AGENT_SYNC_INTERVAL_SEC || 120));
  console.log(
    JSON.stringify({
      message: 'agent sync processed',
      node_id: nodeId,
      cycle_key: cycleKey,
      duplicate: result.duplicate,
      applied_count: result.appliedCount,
      applied_bytes: result.appliedBytes,
      allowed_users: allowedUsers.length,
    }),
  );

  return json({
    ok: true,
    duplicate: result.duplicate,
    cycle_key: cycleKey,
    sync_interval_sec: syncIntervalSec,
    node_enabled: Number(dbNode.enabled) === 1,
    allowed_users: allowedUsers,
  });
}

export async function handleAgentOffline(req, env) {
  if (!env.DB) return json({ error: 'D1 数据库未绑定' }, 503);
  const parsed = await readBoundedJson(req, 8192);
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

  const body = parsed.data && typeof parsed.data === 'object' ? parsed.data : {};
  const nodeId = (req.headers.get('x-node-id') || body.node_id || '').trim();
  if (!nodeId) return json({ error: '缺少 node_id' }, 400);

  const now = Math.floor(Date.now() / 1000);
  let dbNode = await getNode(env.DB, nodeId);
  if (!dbNode) {
    await syncEnvNodesToDb(env.DB, resolveNodes(env), now);
    dbNode = await getNode(env.DB, nodeId);
  }
  if (!dbNode) return json({ error: '节点不存在' }, 404);

  const authed = await authenticateNodeAgent(req, dbNode);
  if (!authed) return json({ error: '节点认证失败' }, 401);

  await updateNodeOffline(env.DB, nodeId, now);
  await writeAuditLog(env.DB, {
    actor: `agent:${nodeId}`,
    action: 'node_offline',
    target: nodeId,
    detail: { reason: typeof body.reason === 'string' ? body.reason.slice(0, 120) : 'shutdown' },
    ip: req.headers.get('cf-connecting-ip'),
    now,
  });

  return json({ ok: true });
}

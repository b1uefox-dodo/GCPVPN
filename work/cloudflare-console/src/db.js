import { GIB } from './gcp.js';
import { randomBase64url, randomHex } from './auth.js';

export async function syncEnvNodesToDb(db, envNodes, now = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(envNodes) || envNodes.length === 0) return;
  const stmts = envNodes.map((node, index) =>
    db
      .prepare(
        `INSERT INTO nodes (
          id, name, project, zone, vm, region, tag, limit_gib, sort_order, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          project = excluded.project,
          zone = excluded.zone,
          vm = excluded.vm,
          region = excluded.region,
          updated_at = excluded.updated_at
        WHERE nodes.project != excluded.project
           OR nodes.zone != excluded.zone
           OR nodes.vm != excluded.vm
           OR nodes.region != excluded.region`,
      )
      .bind(
        node.id,
        node.name || node.id,
        node.project || '',
        node.zone || '',
        node.vm || '',
        node.region || '',
        node.tag || node.id,
        Number(node.limitGiB || 550),
        index,
        now,
        now,
      ),
  );
  await db.batch(stmts);
}

export async function listNodes(db) {
  const res = await db.prepare('SELECT * FROM nodes ORDER BY sort_order ASC, id ASC').all();
  return res.results || [];
}

export async function getNode(db, id) {
  return db.prepare('SELECT * FROM nodes WHERE id = ?').bind(id).first();
}

export async function updateNodeSettings(db, id, patch, now = Math.floor(Date.now() / 1000)) {
  const sets = [];
  const params = [];
  if (typeof patch.name === 'string' && patch.name.trim()) {
    sets.push('name = ?');
    params.push(patch.name.trim().slice(0, 80));
  }
  if (typeof patch.tag === 'string' && patch.tag.trim()) {
    sets.push('tag = ?');
    params.push(patch.tag.trim().slice(0, 80));
  }
  if (patch.limit_gib !== undefined) {
    const lim = Number(patch.limit_gib);
    if (Number.isFinite(lim) && lim >= 1 && lim <= 100000) {
      sets.push('limit_gib = ?');
      params.push(Math.floor(lim));
    }
  }
  if (patch.enabled !== undefined) {
    sets.push('enabled = ?');
    params.push(patch.enabled ? 1 : 0);
  }
  if (patch.sort_order !== undefined && Number.isFinite(Number(patch.sort_order))) {
    sets.push('sort_order = ?');
    params.push(Math.floor(Number(patch.sort_order)));
  }
  if (sets.length === 0) return getNode(db, id);
  sets.push('updated_at = ?');
  params.push(now, id);
  await db.prepare(`UPDATE nodes SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
  return getNode(db, id);
}

export async function setNodeAgentTokenHash(db, id, hash, now = Math.floor(Date.now() / 1000)) {
  await db
    .prepare('UPDATE nodes SET agent_token_hash = ?, updated_at = ? WHERE id = ?')
    .bind(hash, now, id)
    .run();
}

export async function updateNodeGcpState(db, id, state, now = Math.floor(Date.now() / 1000)) {
  const hasTraffic = state.traffic && Number.isFinite(Number(state.traffic.bytes));
  await db
    .prepare(
      `UPDATE nodes SET
        status = COALESCE(?, status),
        current_ip = ?,
        machine_type = COALESCE(?, machine_type),
        gcp_instance_id = COALESCE(?, gcp_instance_id),
        gcp_egress_bytes = COALESCE(?, gcp_egress_bytes),
        gcp_egress_cycle = COALESCE(?, gcp_egress_cycle),
        gcp_synced_at = ?,
        updated_at = ?
      WHERE id = ?`,
    )
    .bind(
      state.status || null,
      state.ip || null,
      state.machine || null,
      state.instanceId || null,
      hasTraffic ? Math.max(0, Math.floor(Number(state.traffic.bytes))) : null,
      hasTraffic ? state.traffic.cycle || null : null,
      now,
      now,
      id,
    )
    .run();
}

export async function updateNodeOffline(db, id, now = Math.floor(Date.now() / 1000)) {
  await db
    .prepare("UPDATE nodes SET status = 'TERMINATED', current_ip = NULL, updated_at = ? WHERE id = ?")
    .bind(now, id)
    .run();
}

export async function getActiveUserCountsByNode(db, nodes, cycleKey, now = Math.floor(Date.now() / 1000), defaultDisabledIds = null) {
  const counts = {};
  for (const n of nodes) counts[n.id] = 0;
  const usersRes = await db
    .prepare('SELECT id, enabled, expire_at FROM users WHERE enabled = 1 AND (expire_at IS NULL OR expire_at > ?)')
    .bind(now)
    .all();
  const quotasRes = await db.prepare('SELECT user_id, node_id, enabled, quota_bytes FROM user_node_quotas').all();
  const usageRes = await db
    .prepare('SELECT user_id, node_id, upload_bytes, download_bytes FROM usage_monthly WHERE cycle_key = ?')
    .bind(cycleKey)
    .all();

  const quotaMap = new Map();
  for (const q of quotasRes.results || []) {
    quotaMap.set(`${q.user_id}:${q.node_id}`, q);
  }
  const usageMap = new Map();
  for (const u of usageRes.results || []) {
    usageMap.set(`${u.user_id}:${u.node_id}`, Number(u.upload_bytes || 0) + Number(u.download_bytes || 0));
  }

  for (const user of usersRes.results || []) {
    for (const node of nodes) {
      if (Number(node.enabled) !== 1) continue;
      const q = quotaMap.get(`${user.id}:${node.id}`);
      const qEnabled = q ? Number(q.enabled) === 1 : !(defaultDisabledIds && defaultDisabledIds.has(node.id));
      if (!qEnabled) continue;
      const used = usageMap.get(`${user.id}:${node.id}`) || 0;
      const quotaBytes = q && q.quota_bytes !== null && q.quota_bytes !== undefined ? Number(q.quota_bytes) : null;
      if (quotaBytes === null || (quotaBytes > 0 && used < quotaBytes)) {
        counts[node.id] = (counts[node.id] || 0) + 1;
      }
    }
  }
  return counts;
}

export async function listUsersWithMatrix(db, nodes, cycleKey, now = Math.floor(Date.now() / 1000), defaultDisabledIds = null) {
  const [usersRes, quotasRes, usageRes] = await db.batch([
    db.prepare('SELECT * FROM users ORDER BY created_at ASC, id ASC'),
    db.prepare('SELECT * FROM user_node_quotas'),
    db.prepare('SELECT user_id, node_id, upload_bytes, download_bytes FROM usage_monthly WHERE cycle_key = ?').bind(cycleKey),
  ]);

  const quotaMap = new Map();
  for (const q of quotasRes.results || []) {
    quotaMap.set(`${q.user_id}:${q.node_id}`, q);
  }
  const usageMap = new Map();
  for (const u of usageRes.results || []) {
    usageMap.set(`${u.user_id}:${u.node_id}`, u);
  }

  return (usersRes.results || []).map((user) => {
    let totalUpload = 0;
    let totalDownload = 0;
    let totalQuota = 0;
    let hasUnlimited = false;
    const nodeQuotas = [];

    for (const node of nodes) {
      const q = quotaMap.get(`${user.id}:${node.id}`);
      const u = usageMap.get(`${user.id}:${node.id}`);
      const uploadBytes = Number(u?.upload_bytes || 0);
      const downloadBytes = Number(u?.download_bytes || 0);
      const usedBytes = uploadBytes + downloadBytes;
      const qEnabled = q ? Number(q.enabled) === 1 : !(defaultDisabledIds && defaultDisabledIds.has(node.id));
      const quotaBytes = q && q.quota_bytes !== null && q.quota_bytes !== undefined ? Number(q.quota_bytes) : null;
      const exceeded = qEnabled && quotaBytes !== null && (quotaBytes <= 0 || usedBytes >= quotaBytes);

      totalUpload += uploadBytes;
      totalDownload += downloadBytes;
      if (qEnabled && Number(node.enabled) === 1) {
        if (quotaBytes === null) {
          hasUnlimited = true;
          totalQuota += Number(node.limit_gib || 550) * GIB;
        } else {
          totalQuota += Math.max(0, quotaBytes);
        }
      }

      nodeQuotas.push({
        node_id: node.id,
        node_name: node.name,
        node_enabled: Number(node.enabled) === 1,
        enabled: qEnabled,
        quota_bytes: quotaBytes,
        quota_gib: quotaBytes === null ? null : Number((quotaBytes / GIB).toFixed(2)),
        upload_bytes: uploadBytes,
        download_bytes: downloadBytes,
        used_bytes: usedBytes,
        exceeded,
      });
    }

    const expired = user.expire_at !== null && user.expire_at !== undefined && Number(user.expire_at) <= now;
    return {
      id: user.id,
      name: user.name,
      note: user.note || '',
      uuid: user.uuid,
      sub_token: user.sub_token,
      enabled: Number(user.enabled) === 1,
      expired,
      expire_at: user.expire_at ?? null,
      created_at: user.created_at,
      updated_at: user.updated_at,
      total_upload_bytes: totalUpload,
      total_download_bytes: totalDownload,
      total_used_bytes: totalUpload + totalDownload,
      total_quota_bytes: totalQuota,
      has_unlimited: hasUnlimited,
      quotas: nodeQuotas,
    };
  });
}

export async function getUserById(db, id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
}

export async function getUserBySubToken(db, subToken) {
  return db.prepare('SELECT * FROM users WHERE sub_token = ?').bind(subToken).first();
}

export async function createUser(db, payload, nodeIds, now = Math.floor(Date.now() / 1000), defaultDisabledIds = null) {
  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (!name || name.length > 64) {
    const err = new Error('用户名不能为空且不超过 64 个字符');
    err.statusCode = 400;
    throw err;
  }
  const note = typeof payload.note === 'string' ? payload.note.trim().slice(0, 200) : '';
  const enabled = payload.enabled === false ? 0 : 1;
  let expireAt = null;
  if (payload.expire_at !== undefined && payload.expire_at !== null && payload.expire_at !== '') {
    const num = Number(payload.expire_at);
    if (!Number.isFinite(num) || num <= 0) {
      const err = new Error('到期时间格式无效');
      err.statusCode = 400;
      throw err;
    }
    expireAt = Math.floor(num);
  }

  const id = `u_${randomHex(6)}`;
  const uuid = crypto.randomUUID();
  const subToken = randomBase64url(32);

  const quotaMap = new Map();
  if (Array.isArray(payload.quotas)) {
    for (const q of payload.quotas) {
      if (q && typeof q.node_id === 'string') {
        quotaMap.set(q.node_id, q);
      }
    }
  } else if (payload.quotas && typeof payload.quotas === 'object') {
    for (const [nid, q] of Object.entries(payload.quotas)) {
      quotaMap.set(nid, q);
    }
  }

  const stmts = [
    db
      .prepare(
        'INSERT INTO users (id, name, note, uuid, sub_token, enabled, expire_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(id, name, note, uuid, subToken, enabled, expireAt, now, now),
  ];

  for (const nodeId of nodeIds) {
    const q = quotaMap.get(nodeId);
    const defaultOn = defaultDisabledIds && defaultDisabledIds.has(nodeId) ? 0 : 1;
    const qEnabled = q && q.enabled !== undefined ? (q.enabled ? 1 : 0) : defaultOn;
    const quotaBytes = parseQuotaBytesInput(q);
    stmts.push(
      db
        .prepare(
          'INSERT INTO user_node_quotas (user_id, node_id, enabled, quota_bytes, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(id, nodeId, qEnabled, quotaBytes, now),
    );
  }

  try {
    await db.batch(stmts);
  } catch (err) {
    if (/UNIQUE constraint/i.test(err?.message || '')) {
      const conflict = new Error('用户名已存在');
      conflict.statusCode = 409;
      throw conflict;
    }
    throw err;
  }

  return getUserById(db, id);
}

function parseQuotaBytesInput(q) {
  if (!q) return null;
  if (q.quota_bytes !== undefined) {
    if (q.quota_bytes === null || q.quota_bytes === '') return null;
    const bytes = Number(q.quota_bytes);
    if (!Number.isFinite(bytes) || bytes < 0) return null;
    return Math.floor(bytes);
  }
  if (q.quota_gib !== undefined) {
    if (q.quota_gib === null || q.quota_gib === '') return null;
    const gib = Number(q.quota_gib);
    if (!Number.isFinite(gib) || gib < 0) return null;
    return Math.floor(gib * GIB);
  }
  return null;
}

export async function updateUser(db, id, patch, now = Math.floor(Date.now() / 1000)) {
  const existing = await getUserById(db, id);
  if (!existing) return null;
  const sets = [];
  const params = [];

  if (patch.name !== undefined) {
    const name = typeof patch.name === 'string' ? patch.name.trim() : '';
    if (!name || name.length > 64) {
      const err = new Error('用户名不能为空且不超过 64 个字符');
      err.statusCode = 400;
      throw err;
    }
    sets.push('name = ?');
    params.push(name);
  }
  if (patch.note !== undefined) {
    sets.push('note = ?');
    params.push(typeof patch.note === 'string' ? patch.note.trim().slice(0, 200) : '');
  }
  if (patch.enabled !== undefined) {
    sets.push('enabled = ?');
    params.push(patch.enabled ? 1 : 0);
  }
  if (patch.expire_at !== undefined) {
    if (patch.expire_at === null || patch.expire_at === '') {
      sets.push('expire_at = NULL');
    } else {
      const num = Number(patch.expire_at);
      if (!Number.isFinite(num) || num <= 0) {
        const err = new Error('到期时间格式无效');
        err.statusCode = 400;
        throw err;
      }
      sets.push('expire_at = ?');
      params.push(Math.floor(num));
    }
  }

  if (sets.length === 0) return existing;
  sets.push('updated_at = ?');
  params.push(now, id);

  try {
    await db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
  } catch (err) {
    if (/UNIQUE constraint/i.test(err?.message || '')) {
      const conflict = new Error('用户名已存在');
      conflict.statusCode = 409;
      throw conflict;
    }
    throw err;
  }
  return getUserById(db, id);
}

export async function deleteUser(db, id) {
  const res = await db.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
  return Number(res?.meta?.changes || 0) > 0;
}

export async function resetUserCredentials(
  db,
  id,
  { resetUuid = false, resetToken = false },
  now = Math.floor(Date.now() / 1000),
) {
  const existing = await getUserById(db, id);
  if (!existing) return null;
  const sets = [];
  const params = [];
  if (resetUuid) {
    sets.push('uuid = ?');
    params.push(crypto.randomUUID());
  }
  if (resetToken) {
    sets.push('sub_token = ?');
    params.push(randomBase64url(32));
  }
  if (sets.length === 0) return existing;
  sets.push('updated_at = ?');
  params.push(now, id);
  await db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
  return getUserById(db, id);
}

export async function upsertUserQuotas(db, userId, quotas, validNodeIds, now = Math.floor(Date.now() / 1000)) {
  const validSet = new Set(validNodeIds);
  const items = Array.isArray(quotas)
    ? quotas
    : Object.entries(quotas || {}).map(([node_id, val]) => ({ node_id, ...(val || {}) }));

  const stmts = [];
  for (const item of items) {
    if (!item || typeof item.node_id !== 'string' || !validSet.has(item.node_id)) continue;
    const enabled = item.enabled === false || item.enabled === 0 ? 0 : 1;
    const quotaBytes = parseQuotaBytesInput(item);
    stmts.push(
      db
        .prepare(
          `INSERT INTO user_node_quotas (user_id, node_id, enabled, quota_bytes, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, node_id) DO UPDATE SET
             enabled = excluded.enabled,
             quota_bytes = excluded.quota_bytes,
             updated_at = excluded.updated_at`,
        )
        .bind(userId, item.node_id, enabled, quotaBytes, now),
    );
  }
  if (stmts.length > 0) {
    await db.batch(stmts);
  }
}

export async function getUserSubscriptionSnapshot(db, userId, nodes, cycleKey, defaultDisabledIds = null) {
  const [quotasRes, usageRes] = await db.batch([
    db.prepare('SELECT node_id, enabled, quota_bytes FROM user_node_quotas WHERE user_id = ?').bind(userId),
    db
      .prepare('SELECT node_id, upload_bytes, download_bytes FROM usage_monthly WHERE cycle_key = ? AND user_id = ?')
      .bind(cycleKey, userId),
  ]);
  const quotaMap = new Map();
  for (const q of quotasRes.results || []) quotaMap.set(q.node_id, q);
  const usageMap = new Map();
  for (const u of usageRes.results || []) usageMap.set(u.node_id, u);

  let upload = 0;
  let download = 0;
  let total = 0;
  const eligibleNodes = [];

  for (const node of nodes) {
    const q = quotaMap.get(node.id);
    const u = usageMap.get(node.id);
    const up = Number(u?.upload_bytes || 0);
    const down = Number(u?.download_bytes || 0);
    const used = up + down;
    const qEnabled = q ? Number(q.enabled) === 1 : !(defaultDisabledIds && defaultDisabledIds.has(node.id));
    const quotaBytes = q && q.quota_bytes !== null && q.quota_bytes !== undefined ? Number(q.quota_bytes) : null;

    if (qEnabled && Number(node.enabled) === 1) {
      upload += up;
      download += down;
      if (quotaBytes === null) {
        total += Number(node.limit_gib || 550) * GIB;
      } else {
        total += Math.max(0, quotaBytes);
      }
    }

    const exceeded = !qEnabled || (quotaBytes !== null && (quotaBytes <= 0 || used >= quotaBytes));
    eligibleNodes.push({
      node,
      qEnabled,
      quotaBytes,
      usedBytes: used,
      exceeded,
    });
  }

  return { upload, download, total, eligibleNodes };
}

export async function getAllowedUsersForNode(db, nodeId, cycleKey, now = Math.floor(Date.now() / 1000)) {
  const res = await db
    .prepare(
      `SELECT u.id AS user_id, u.uuid AS uuid
       FROM users u
       LEFT JOIN user_node_quotas q ON q.user_id = u.id AND q.node_id = ?
       LEFT JOIN usage_monthly m ON m.cycle_key = ? AND m.user_id = u.id AND m.node_id = ?
       WHERE u.enabled = 1
         AND (u.expire_at IS NULL OR u.expire_at > ?)
         AND COALESCE(q.enabled, 1) = 1
         AND (q.quota_bytes IS NULL OR (q.quota_bytes > 0 AND COALESCE(m.upload_bytes, 0) + COALESCE(m.download_bytes, 0) < q.quota_bytes))
       ORDER BY u.created_at ASC, u.id ASC`,
    )
    .bind(nodeId, cycleKey, nodeId, now)
    .all();

  return (res.results || []).map((row) => ({
    user_id: row.user_id,
    email: row.user_id,
    uuid: row.uuid,
    flow: 'xtls-rprx-vision',
  }));
}

export async function recordAgentSyncBatch(
  db,
  { nodeId, dbNode = null, batchId, cycleKey, ip, localTxBytes, localTxCycle, xrayVersion, deltas = [], now = Math.floor(Date.now() / 1000) },
) {
  const validDeltas = [];
  let totalDeltaBytes = 0;
  if (Array.isArray(deltas) && deltas.length > 0) {
    const existingUsersRes = await db.prepare('SELECT id FROM users').all();
    const existingUserIds = new Set((existingUsersRes.results || []).map((r) => r.id));

    for (const item of deltas) {
      if (!item || typeof item !== 'object') continue;
      const uid = typeof item.user_id === 'string' ? item.user_id : typeof item.email === 'string' ? item.email : '';
      if (!uid || !existingUserIds.has(uid)) continue;
      const up = Math.max(0, Math.floor(Number(item.upload_bytes || 0)));
      const down = Math.max(0, Math.floor(Number(item.download_bytes || 0)));
      if (up === 0 && down === 0) continue;
      validDeltas.push({ user_id: uid, upload_bytes: up, download_bytes: down });
      totalDeltaBytes += up + down;
    }
  }

  const HEARTBEAT_PERSIST_INTERVAL = 300;
  const NIC_JUMP_BYTES = 50 * 1048576;
  const hasLocalTx =
    localTxBytes !== null && localTxBytes !== undefined && Number.isFinite(Number(localTxBytes));
  const cleanLocalTx = hasLocalTx ? Math.max(0, Math.floor(Number(localTxBytes))) : null;
  const shouldUpdateNode =
    !dbNode ||
    dbNode.status !== 'RUNNING' ||
    (ip && ip !== dbNode.current_ip) ||
    (xrayVersion && xrayVersion !== dbNode.agent_xray_version) ||
    (localTxCycle && localTxCycle !== dbNode.local_tx_cycle) ||
    now - Number(dbNode.agent_last_seen_at || 0) >= HEARTBEAT_PERSIST_INTERVAL ||
    (cleanLocalTx !== null && Math.abs(cleanLocalTx - Number(dbNode.local_tx_bytes || 0)) >= NIC_JUMP_BYTES);

  const updateHeartbeatStmt = shouldUpdateNode
    ? db
        .prepare(
          `UPDATE nodes SET
            status = 'RUNNING',
            current_ip = COALESCE(?, current_ip),
            local_tx_bytes = COALESCE(?, local_tx_bytes),
            local_tx_cycle = COALESCE(?, local_tx_cycle),
            agent_last_seen_at = ?,
            agent_xray_version = COALESCE(?, agent_xray_version),
            updated_at = ?
          WHERE id = ?`,
        )
        .bind(
          ip || null,
          cleanLocalTx,
          localTxCycle || null,
          now,
          xrayVersion || null,
          now,
          nodeId,
        )
    : null;

  let duplicate = false;

  if (batchId && typeof batchId === 'string' && validDeltas.length > 0) {
    const cleanBatchId = batchId.trim().slice(0, 128);
    const stmts = [
      db
        .prepare(
          'INSERT INTO sync_batches (batch_id, node_id, cycle_key, delta_count, total_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(cleanBatchId, nodeId, cycleKey, validDeltas.length, totalDeltaBytes, now),
    ];
    for (const d of validDeltas) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO usage_monthly (cycle_key, user_id, node_id, upload_bytes, download_bytes, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(cycle_key, user_id, node_id) DO UPDATE SET
               upload_bytes = usage_monthly.upload_bytes + excluded.upload_bytes,
               download_bytes = usage_monthly.download_bytes + excluded.download_bytes,
               updated_at = excluded.updated_at`,
          )
          .bind(cycleKey, d.user_id, nodeId, d.upload_bytes, d.download_bytes, now),
      );
    }
    if (updateHeartbeatStmt) stmts.push(updateHeartbeatStmt);

    try {
      await db.batch(stmts);
      // Bounded probabilistic cleanup so pruning never spikes daily writes
      if (Math.random() < 0.02) {
        await db
          .prepare(
            'DELETE FROM sync_batches WHERE batch_id IN (SELECT batch_id FROM sync_batches WHERE created_at < ? LIMIT 200)',
          )
          .bind(now - 3 * 86400)
          .run();
      }
    } catch (err) {
      if (/UNIQUE constraint/i.test(err?.message || '')) {
        duplicate = true;
        if (updateHeartbeatStmt) await updateHeartbeatStmt.run();
      } else {
        throw err;
      }
    }
  } else {
    const stmts = [];
    for (const d of validDeltas) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO usage_monthly (cycle_key, user_id, node_id, upload_bytes, download_bytes, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(cycle_key, user_id, node_id) DO UPDATE SET
               upload_bytes = usage_monthly.upload_bytes + excluded.upload_bytes,
               download_bytes = usage_monthly.download_bytes + excluded.download_bytes,
               updated_at = excluded.updated_at`,
          )
          .bind(cycleKey, d.user_id, nodeId, d.upload_bytes, d.download_bytes, now),
      );
    }
    if (updateHeartbeatStmt) stmts.push(updateHeartbeatStmt);
    if (stmts.length > 0) {
      await db.batch(stmts);
    }
  }

  return {
    duplicate,
    appliedCount: duplicate ? 0 : validDeltas.length,
    appliedBytes: duplicate ? 0 : totalDeltaBytes,
    heartbeatWritten: shouldUpdateNode,
  };
}

export async function writeAuditLog(
  db,
  { actor, action, target = null, detail = null, ip = null, now = Math.floor(Date.now() / 1000) },
) {
  try {
    const detailStr = detail === null || detail === undefined ? null : typeof detail === 'string' ? detail : JSON.stringify(detail);
    await db
      .prepare('INSERT INTO audit_logs (actor, action, target, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(actor, action, target, detailStr, ip, now)
      .run();
    // Keep latest 500 audit records
    await db
      .prepare(
        'DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT 500)',
      )
      .run();
  } catch (err) {
    console.error(JSON.stringify({ message: 'audit log write failed', error: err?.message || String(err) }));
  }
}

export async function listAuditLogs(db, limit = 50) {
  const safeLimit = Math.min(200, Math.max(1, Number(limit || 50)));
  const res = await db
    .prepare('SELECT id, actor, action, target, detail, ip, created_at FROM audit_logs ORDER BY id DESC LIMIT ?')
    .bind(safeLimit)
    .all();
  return res.results || [];
}

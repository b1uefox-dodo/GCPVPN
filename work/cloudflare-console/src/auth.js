const te = new TextEncoder();

export const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

export function base64url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < arr.length; i += 1) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export function fromBase64url(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function randomBase64url(byteLength = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export function randomHex(byteLength = 6) {
  const arr = crypto.getRandomValues(new Uint8Array(byteLength));
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', te.encode(String(input)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const randomKeyBytes = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey(
    'raw',
    randomKeyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
  const sigA = await crypto.subtle.sign('HMAC', key, te.encode(a));
  return crypto.subtle.verify('HMAC', key, sigA, te.encode(b));
}

export async function readBoundedJson(req, maxBytes = 32768) {
  const cl = Number(req.headers.get('content-length') || 0);
  if (Number.isFinite(cl) && cl > maxBytes) {
    return { ok: false, status: 413, error: '请求体过大' };
  }
  if (!req.body) {
    return { ok: false, status: 400, error: '请求体为空' };
  }
  const reader = req.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: '请求体过大' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: '读取请求体失败' };
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(combined);
  if (!text.trim()) return { ok: false, status: 400, error: '请求体为空' };
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: 'JSON 格式无效' };
  }
}

export function checkCsrf(req, url, { allowEmptyBody = false } = {}) {
  if (req.headers.get('origin') !== url.origin) {
    return json({ error: '请求来源无效' }, 403);
  }
  if (!allowEmptyBody) {
    const ct = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (ct !== 'application/json') {
      return json({ error: '请求类型无效' }, 403);
    }
  }
  return null;
}

async function sessionHmacKey(password) {
  return crypto.subtle.importKey(
    'raw',
    te.encode(`node-console-session-v1:${password}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function verifyAdminSession(req, env) {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 8 || !env.LOGIN_LIMITER) {
    return false;
  }
  const cookieHeader = req.headers.get('cookie') || '';
  const pair = cookieHeader
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith('__Host-node_session='));
  if (!pair) return false;
  const value = pair.slice('__Host-node_session='.length);
  if (!value) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const [expires, nonce, signature] = parts;
  if (
    !/^\d{10}$/.test(expires) ||
    !/^[\w-]{22}$/.test(nonce) ||
    !/^[\w-]{43}$/.test(signature)
  ) {
    return false;
  }
  const now = Math.floor(Date.now() / 1000);
  if (Number(expires) <= now || Number(expires) > now + 43200) return false;
  try {
    const key = await sessionHmacKey(env.ADMIN_PASSWORD);
    return await crypto.subtle.verify('HMAC', key, fromBase64url(signature), te.encode(`${expires}.${nonce}`));
  } catch {
    return false;
  }
}

export async function handleLoginPost(req, env, url) {
  const csrfErr = checkCsrf(req, url);
  if (csrfErr) return csrfErr;
  if (!env.LOGIN_LIMITER || !env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 8) {
    return json({ error: '服务未设置' }, 503);
  }
  const ip = req.headers.get('cf-connecting-ip');
  if (!ip) return json({ error: '无法验证访问来源' }, 403);
  const { success } = await env.LOGIN_LIMITER.limit({ key: ip });
  if (!success) return json({ error: '登录尝试过多' }, 429);

  const parsed = await readBoundedJson(req, 1024);
  if (!parsed.ok) {
    if (parsed.status === 413) return json({ error: '请求无效' }, 413);
    return json({ error: '登录失败' }, 401);
  }
  const password = parsed.data?.password;
  if (typeof password !== 'string' || !password || password.length > 256) {
    return json({ error: '登录失败' }, 401);
  }
  const matched = await constantTimeEqual(env.ADMIN_PASSWORD, password);
  if (!matched) {
    return json({ error: '登录失败' }, 401);
  }

  const rawTtl = Number(env.SESSION_TTL_SECONDS || 43200);
  const ttl = Number.isFinite(rawTtl) ? Math.min(43200, Math.max(300, Math.floor(rawTtl))) : 43200;
  const expires = String(Math.floor(Date.now() / 1000) + ttl);
  const nonce = randomBase64url(16);
  const data = `${expires}.${nonce}`;
  const sigBuf = await crypto.subtle.sign('HMAC', await sessionHmacKey(env.ADMIN_PASSWORD), te.encode(data));
  const signature = base64url(sigBuf);

  return new Response('{"ok":true}', {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'set-cookie': `__Host-node_session=${data}.${signature}; Path=/; Max-Age=${ttl}; Secure; HttpOnly; SameSite=Strict`,
    },
  });
}

export function handleLogoutPost(req, url) {
  const csrfErr = checkCsrf(req, url, { allowEmptyBody: true });
  if (csrfErr) return csrfErr;
  return new Response('{"ok":true}', {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'set-cookie': '__Host-node_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict',
    },
  });
}

export async function checkSubRateLimit(req, env) {
  if (!env.SUB_LIMITER) return true;
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  const { success } = await env.SUB_LIMITER.limit({ key: `sub:${ip}` });
  return success;
}

export async function authenticateNodeAgent(req, dbNode) {
  if (!dbNode || !dbNode.agent_token_hash) return false;
  const authHeader = req.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice(7).trim();
  if (!token || token.length < 16 || token.length > 256) return false;
  const tokenHash = await sha256Hex(token);
  return constantTimeEqual(tokenHash, dbNode.agent_token_hash);
}

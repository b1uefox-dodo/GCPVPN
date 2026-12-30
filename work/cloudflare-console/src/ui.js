export const LOGIN_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>节点控制台登录</title>
<style>
  :root{font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;color:#17251f;background:#f4f7f2}
  *{box-sizing:border-box}
  body{margin:0;display:grid;place-items:center;min-height:100vh;padding:20px}
  main{background:#fff;border:1px solid #dce6dd;border-radius:18px;padding:32px;width:min(92vw,380px);box-shadow:0 8px 28px rgba(19,61,46,.07)}
  .logo{font-size:12px;font-weight:700;letter-spacing:.08em;color:#276b48;margin-bottom:10px}
  h1{margin:0 0 8px;font-size:24px}
  p{margin:0 0 18px;color:#627567;font-size:14px;line-height:1.5}
  input,button{width:100%;padding:12px 14px;border-radius:10px;font:inherit;font-size:15px}
  input{border:1px solid #b8c9bc;outline:none}
  input:focus{border-color:#196841;box-shadow:0 0 0 3px rgba(25,104,65,.12)}
  button{margin-top:14px;background:#196841;color:#fff;border:0;font-weight:650;cursor:pointer}
  button:hover{background:#145635}
  button:disabled{opacity:.6;cursor:not-allowed}
  #e{margin:14px 0 0;min-height:20px;color:#b23d2d;font-size:13px}
</style>
</head>
<body>
<main>
  <div class="logo">● NODE / CONTROL</div>
  <h1>多节点管理后台</h1>
  <p>请输入管理员控制台密码。</p>
  <form id="f">
    <input id="p" type="password" autocomplete="current-password" required aria-label="密码" placeholder="控制台密码">
    <button id="b" type="submit">登录控制台</button>
  </form>
  <p id="e" role="status"></p>
</main>
<script>
document.getElementById('f').onsubmit = async (e) => {
  e.preventDefault();
  const btn = document.getElementById('b');
  const err = document.getElementById('e');
  btn.disabled = true;
  err.textContent = '';
  try {
    const r = await fetch('/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: document.getElementById('p').value })
    });
    if (r.ok) {
      location.href = '/';
    } else {
      err.textContent = r.status === 429 ? '尝试次数过多，请稍后重试。' : '登录失败或服务尚未设置。';
    }
  } catch {
    err.textContent = '网络请求失败，请重试。';
  } finally {
    btn.disabled = false;
  }
};
</script>
</body>
</html>`;

export const CONSOLE_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>多节点与用户控制台</title>
<style>
  :root{font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;color:#17251f;background:#f4f7f2}
  *{box-sizing:border-box}
  body{margin:0}
  header{background:#133d2e;color:#fff;padding:20px max(20px,calc((100vw - 1220px)/2)) 56px}
  .top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
  .logo{font-weight:750;letter-spacing:.04em;font-size:14px}
  .top-right{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .badge-top{background:rgba(255,255,255,.12);color:#d7eedc;padding:6px 11px;border-radius:999px;font-size:12px}
  .ghost{background:rgba(255,255,255,.14);color:#fff;padding:8px 13px;border-radius:9px;font-size:13px;border:0;cursor:pointer;font-weight:600}
  .ghost:hover{background:rgba(255,255,255,.24)}
  h1{font-size:28px;margin:26px 0 6px}
  header p{margin:0;color:#c7dece;font-size:14px}
  .wrap{max-width:1220px;margin:-30px auto 48px;padding:0 18px}
  .tabs{display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap}
  .tab{background:#fff;color:#335141;border:1px solid #d9e4da;padding:10px 18px;border-radius:12px;font-size:14px;font-weight:650;cursor:pointer;box-shadow:0 2px 8px rgba(19,61,46,.05)}
  .tab.active{background:#196841;color:#fff;border-color:#196841}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px;align-items:start}
  .card{background:#fff;border:1px solid #dfe8e0;border-radius:16px;padding:20px;box-shadow:0 4px 18px rgba(29,65,37,.04)}
  .node-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:14px}
  .node-title{font-size:18px;font-weight:750;margin:0 0 4px}
  .subtext{font-size:12px;color:#687b6e;line-height:1.5}
  .pill{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:650;background:#eef3ee;color:#4a5e51}
  .pill.ok{background:#e3f4ea;color:#16653d}
  .pill.warn{background:#fef3db;color:#9a5b13}
  .pill.err{background:#fdecea;color:#b23d2d}
  .metrics{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .metric{background:#f7faf7;border:1px solid #e7efe7;border-radius:12px;padding:12px}
  .label{font-size:12px;color:#687b6e}
  .val{font-size:16px;font-weight:700;margin:5px 0 3px;word-break:break-all}
  .box{margin-top:12px;padding:13px;border:1px solid #e7efe7;border-radius:12px;background:#fcfefc}
  .row-between{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
  .bar{height:8px;background:#e9efe8;border-radius:999px;overflow:hidden;margin:9px 0 6px}
  .bar span{display:block;height:100%;background:#3ea26f;width:0;transition:width .25s ease}
  .bar span.warn{background:#d9822b}
  .bar span.danger{background:#c94a38}
  .controls{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
  button{border:0;border-radius:10px;padding:9px 13px;font:inherit;font-size:13px;font-weight:650;cursor:pointer;background:#eaf2eb;color:#245640}
  button:hover:not(:disabled){filter:brightness(.97)}
  button.primary{background:#196841;color:#fff}
  button.danger{background:#fff0ec;color:#b23d2d}
  button.mini{padding:6px 10px;font-size:12px;border-radius:8px}
  button:disabled{opacity:.48;cursor:not-allowed}
  .msg{min-height:18px;margin-top:10px;font-size:13px;color:#8e5b28}
  .toolbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}
  .inline-form{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  input,select,textarea{padding:9px 11px;border:1px solid #c6d5c8;border-radius:9px;font:inherit;font-size:13px;background:#fff}
  input:focus,select:focus,textarea:focus{outline:none;border-color:#196841}
  .users-list{display:flex;flex-direction:column;gap:14px}
  .user-header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
  .mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;background:#f3f6f2;padding:3px 7px;border-radius:6px;word-break:break-all}
  .quota-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-top:12px}
  .quota-item{background:#f8fbf8;border:1px solid #e6eee7;border-radius:11px;padding:11px}
  .sub-box{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px;padding:10px 12px;background:#f6faf6;border:1px solid #e5ede6;border-radius:10px}
  .modal-backdrop{position:fixed;inset:0;background:rgba(15,34,25,.48);display:grid;place-items:center;padding:18px;z-index:50}
  .modal-backdrop[hidden]{display:none}
  .modal{background:#fff;border-radius:16px;padding:22px;width:min(96vw,580px);max-height:90vh;overflow:auto;box-shadow:0 16px 40px rgba(0,0,0,.22)}
  .modal h3{margin:0 0 10px;font-size:18px}
  .field{margin-bottom:12px}
  .field label{display:block;font-size:12px;font-weight:650;color:#4a5e51;margin-bottom:5px}
  .field input,.field select{width:100%}
  .matrix-row{display:grid;grid-template-columns:1.2fr .7fr 1fr;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid #edf2ed}
  pre.code{background:#12241b;color:#dff3e4;padding:12px;border-radius:10px;font-size:12px;line-height:1.5;overflow:auto;white-space:pre-wrap;word-break:break-all}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:9px 10px;border-bottom:1px solid #ecf1ec;vertical-align:top}
  th{color:#5d7063;font-weight:650;font-size:12px}
  .hidden{display:none!important}
  @media(max-width:700px){.grid{grid-template-columns:1fr}.metrics{grid-template-columns:1fr}.matrix-row{grid-template-columns:1fr}}
</style>
</head>
<body>
<header>
  <div class="top">
    <span class="logo">● NODE / CONTROL PRO</span>
    <div class="top-right">
      <span class="badge-top" id="cycleBadge">账期读取中…</span>
      <button class="ghost" id="btnRefreshAll">刷新全部</button>
      <button class="ghost" id="btnLogout">退出登录</button>
    </div>
  </div>
  <h1>多节点 GCP 与商业级用户控制台</h1>
  <p>实时管理多账号 GCP 实例、用户 × 节点独立月配额、永久动态订阅与零端口 Xray 同步。</p>
</header>

<main class="wrap">
  <div class="tabs">
    <button class="tab active" data-tab="nodes">节点管控</button>
    <button class="tab" data-tab="users">用户与配额</button>
    <button class="tab" data-tab="audit">审计日志</button>
  </div>

  <section id="panel-nodes">
    <div id="nodesGrid" class="grid"></div>
  </section>

  <section id="panel-users" class="hidden">
    <div class="card" style="margin-bottom:16px">
      <div class="toolbar">
        <div>
          <h2 style="margin:0 0 4px;font-size:17px">用户与配额管理</h2>
          <div class="subtext">支持每用户独立 UUID、高熵订阅 Token、按「用户 × 节点」设置月配额（每月 1 日自动清零）。</div>
        </div>
        <div class="inline-form">
          <label class="subtext" for="cycleInput">查看账期：</label>
          <input id="cycleInput" type="month">
          <button id="btnReloadUsers">切换</button>
          <button class="primary" id="btnOpenCreateUser">+ 新增用户</button>
        </div>
      </div>
      <div id="usersSummary" class="subtext"></div>
    </div>
    <div id="usersList" class="users-list"></div>
  </section>

  <section id="panel-audit" class="hidden">
    <div class="card">
      <div class="toolbar">
        <h2 style="margin:0;font-size:17px">最近操作与节点事件日志</h2>
        <button id="btnReloadAudit" class="mini">刷新日志</button>
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>目标</th><th>详情</th><th>IP</th></tr></thead>
          <tbody id="auditBody"></tbody>
        </table>
      </div>
    </div>
  </section>
</main>

<div id="modalBackdrop" class="modal-backdrop" hidden>
  <div class="modal" role="dialog" aria-modal="true">
    <div class="row-between" style="margin-bottom:12px">
      <h3 id="modalTitle">操作</h3>
      <button class="mini" id="modalClose">关闭</button>
    </div>
    <div id="modalBody"></div>
  </div>
</div>

<script>
const GIB = 1073741824;
const STATUS_MAP = {
  RUNNING: '运行中',
  TERMINATED: '已停止',
  STOPPING: '正在停止',
  PROVISIONING: '正在启动',
  STAGING: '正在启动',
  SUSPENDED: '已暂停',
  UNKNOWN: '未知',
};
const state = { nodes: [], users: [], cycleKey: '', activeTab: 'nodes' };

const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
}
function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (b >= GIB) return (b / GIB).toFixed(2) + ' GiB';
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MiB';
  if (b >= 1024) return (b / 1024).toFixed(1) + ' KiB';
  return b + ' B';
}
function fmtTime(sec) {
  if (!sec) return '—';
  return new Date(Number(sec) * 1000).toLocaleString('zh-CN', { hour12: false });
}
async function api(path, options = {}) {
  const r = await fetch(path, { cache: 'no-store', ...options });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) {
    location.href = '/login';
    throw new Error('登录已过期');
  }
  if (!r.ok) throw new Error(j.error || '请求失败');
  return j;
}
function copyText(text, msgEl) {
  navigator.clipboard.writeText(text).then(() => {
    if (msgEl) msgEl.textContent = '已复制到剪贴板';
  }).catch(() => {
    if (msgEl) msgEl.textContent = '复制失败，请手动复制';
  });
}

function openModal(title, renderFn) {
  $('modalTitle').textContent = title;
  const body = $('modalBody');
  body.textContent = '';
  renderFn(body);
  $('modalBackdrop').hidden = false;
}
function closeModal() {
  $('modalBackdrop').hidden = true;
}
$('modalClose').onclick = closeModal;
$('modalBackdrop').onclick = (e) => {
  if (e.target === $('modalBackdrop')) closeModal();
};

for (const btn of document.querySelectorAll('.tab')) {
  btn.onclick = () => {
    const t = btn.dataset.tab;
    state.activeTab = t;
    for (const b of document.querySelectorAll('.tab')) b.classList.toggle('active', b === btn);
    $('panel-nodes').classList.toggle('hidden', t !== 'nodes');
    $('panel-users').classList.toggle('hidden', t !== 'users');
    $('panel-audit').classList.toggle('hidden', t !== 'audit');
    if (t === 'users') loadUsers();
    if (t === 'audit') loadAudit();
  };
}

$('btnLogout').onclick = async () => {
  await fetch('/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
};

function renderNodes() {
  const grid = $('nodesGrid');
  grid.textContent = '';
  const now = Math.floor(Date.now() / 1000);

  for (const n of state.nodes) {
    const card = el('article', 'card');
    const head = el('div', 'node-head');
    const left = el('div');
    left.append(el('h2', 'node-title', n.name || n.id));
    left.append(el('div', 'subtext', (n.vm || '—') + ' · ' + (n.zone || '—') + ' · 标签 ' + (n.tag || n.id)));

    const right = el('div', 'inline-form');
    const st = n.status || 'UNKNOWN';
    const stPill = el('span', 'pill ' + (st === 'RUNNING' ? 'ok' : st === 'TERMINATED' ? '' : 'warn'), STATUS_MAP[st] || st);
    const enPill = el('span', 'pill ' + (n.enabled ? 'ok' : 'err'), n.enabled ? '已上架' : '已下线');
    right.append(stPill, enPill);
    head.append(left, right);

    const metrics = el('div', 'metrics');
    const mIp = el('div', 'metric');
    mIp.append(el('div', 'label', '当前公网临时 IP'), el('div', 'val', n.ip || '暂无'), el('div', 'subtext', '项目: ' + (n.project || '—')));
    const mAgent = el('div', 'metric');
    const lastSeen = Number(n.agent_last_seen_at || 0);
    const online = lastSeen > 0 && now - lastSeen <= 450;
    const agentStateText = !n.has_agent_token
      ? '未生成密钥'
      : online
        ? '同步正常 (' + (now - lastSeen) + 's 前)'
        : lastSeen > 0
          ? '心跳超时 (' + fmtTime(lastSeen) + ')'
          : '等待首次同步';
    mAgent.append(
      el('div', 'label', '节点同步 Agent'),
      el('div', 'val', agentStateText),
      el('div', 'subtext', '放行用户: ' + (n.active_user_count ?? 0) + ' 人 · ' + (n.agent_xray_version || n.machine || '—')),
    );
    metrics.append(mIp, mAgent);

    const tBox = el('div', 'box');
    const tHead = el('div', 'row-between');
    const lim = Number(n.limit_gib || 550);
    tHead.append(el('strong', '', 'GCP 出站流量（太平洋账期）'), el('span', 'subtext', '停机阈值 ' + lim + ' GiB'));
    const bar = el('div', 'bar');
    const fill = el('span');
    bar.append(fill);

    const gcpBytes = n.traffic?.bytes ?? n.gcp_egress_bytes;
    let trafficLine = n.trafficError || '暂无 GCP Monitoring 数据';
    if (gcpBytes !== null && gcpBytes !== undefined) {
      const gib = Number(gcpBytes) / GIB;
      const pct = Math.min(100, (gib / lim) * 100);
      fill.style.width = pct.toFixed(1) + '%';
      fill.className = pct >= 95 ? 'danger' : pct >= 80 ? 'warn' : '';
      trafficLine = 'GCP Monitoring: ' + gib.toFixed(2) + ' GiB / ' + lim + ' GiB';
    }
    const localInfo =
      n.local_tx_bytes !== null && n.local_tx_bytes !== undefined
        ? ' ｜ 本机网卡统计: ' + fmtBytes(n.local_tx_bytes) + (n.local_tx_cycle ? ' (' + n.local_tx_cycle + ')' : '')
        : '';
    tBox.append(tHead, bar, el('div', 'subtext', trafficLine + localInfo));

    const msg = el('div', 'msg');
    const controls = el('div', 'controls');
    const btnRefresh = el('button', 'mini', '刷新状态');
    const btnStart = el('button', 'primary mini', '启动');
    const btnStop = el('button', 'danger mini', '停止');
    const btnEdit = el('button', 'mini', '节点设置');
    const btnToken = el('button', 'mini', n.has_agent_token ? '轮换同步密钥' : '生成同步密钥');

    btnStart.disabled = !n.configured || st !== 'TERMINATED';
    btnStop.disabled = !n.configured || st !== 'RUNNING';

    btnRefresh.onclick = async () => {
      btnRefresh.disabled = true;
      msg.textContent = '正在刷新 GCP 状态…';
      try {
        const updated = await api('/api/status?node=' + encodeURIComponent(n.id));
        const idx = state.nodes.findIndex((x) => x.id === n.id);
        if (idx >= 0) state.nodes[idx] = { ...state.nodes[idx], ...updated };
        renderNodes();
      } catch (e) {
        msg.textContent = e.message;
        btnRefresh.disabled = false;
      }
    };

    btnStart.onclick = () => triggerAction(n, 'start', msg);
    btnStop.onclick = () => triggerAction(n, 'stop', msg);
    btnEdit.onclick = () => openNodeSettingsModal(n);
    btnToken.onclick = () => openNodeTokenModal(n);

    controls.append(btnRefresh, btnStart, btnStop, btnEdit, btnToken);
    card.append(head, metrics, tBox, controls, msg);
    grid.append(card);
  }
}

async function triggerAction(node, action, msgEl) {
  const tip = action === 'stop'
    ? '停止节点 ' + node.name + '？当前连接会中断，临时 IP 可能释放。'
    : '启动节点 ' + node.name + '？开机后节点 Agent 会自动同步最新 IP 与用户清单。';
  if (!confirm(tip)) return;
  try {
    msgEl.textContent = '正在提交指令…';
    const d = await api('/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ node: node.id, action }),
    });
    msgEl.textContent = d.message || '操作已提交';
    setTimeout(() => loadNodes(false), 6000);
  } catch (e) {
    msgEl.textContent = e.message;
  }
}

function openNodeSettingsModal(n) {
  openModal('编辑节点：' + n.name, (body) => {
    const form = el('form');
    const fName = el('div', 'field');
    fName.append(el('label', '', '节点显示名称'));
    const inName = el('input'); inName.value = n.name || ''; inName.required = true;
    fName.append(inName);

    const fTag = el('div', 'field');
    fTag.append(el('label', '', '订阅节点名 (Tag)'));
    const inTag = el('input'); inTag.value = n.tag || ''; inTag.required = true;
    fTag.append(inTag);

    const fLim = el('div', 'field');
    fLim.append(el('label', '', 'GCP 安全阈值 (GiB)'));
    const inLim = el('input'); inLim.type = 'number'; inLim.min = '1'; inLim.value = String(n.limit_gib || 550);
    fLim.append(inLim);

    const fEn = el('div', 'field');
    const lbl = el('label');
    const chk = el('input'); chk.type = 'checkbox'; chk.checked = Boolean(n.enabled); chk.style.width = 'auto'; chk.style.marginRight = '8px';
    lbl.append(chk, document.createTextNode('启用该节点（允许同步与下发到用户订阅）'));
    fEn.append(lbl);

    const msg = el('div', 'msg');
    const btnSave = el('button', 'primary', '保存设置');
    btnSave.type = 'submit';
    form.append(fName, fTag, fLim, fEn, btnSave, msg);
    form.onsubmit = async (e) => {
      e.preventDefault();
      btnSave.disabled = true;
      try {
        await api('/api/nodes/' + encodeURIComponent(n.id), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: inName.value,
            tag: inTag.value,
            limit_gib: Number(inLim.value),
            enabled: chk.checked,
          }),
        });
        closeModal();
        await loadNodes(false);
      } catch (err) {
        msg.textContent = err.message;
        btnSave.disabled = false;
      }
    };
    body.append(form);
  });
}

function openNodeTokenModal(n) {
  openModal('节点同步密钥：' + n.name, (body) => {
    body.append(el('p', 'subtext', '生成新密钥后，旧密钥会立即失效。新密钥仅在此处明文展示一次，请立即复制到对应 GCP 节点部署。'));
    const msg = el('div', 'msg');
    const out = el('div');
    const btnGen = el('button', 'primary', n.has_agent_token ? '确认轮换同步密钥' : '立即生成同步密钥');
    btnGen.onclick = async () => {
      btnGen.disabled = true;
      try {
        const res = await api('/api/nodes/' + encodeURIComponent(n.id) + '/token', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        out.textContent = '';
        out.append(el('div', 'label', 'Agent Token（仅显示一次）：'));
        const preTok = el('pre', 'code', res.token);
        const btnCopyTok = el('button', 'mini', '复制 Token');
        btnCopyTok.onclick = () => copyText(res.token, msg);

        out.append(preTok, btnCopyTok, el('div', 'label', '节点安装参数命令：'));
        const preCmd = el('pre', 'code', res.install_command);
        const btnCopyCmd = el('button', 'mini', '复制安装命令');
        btnCopyCmd.onclick = () => copyText(res.install_command, msg);
        out.append(preCmd, btnCopyCmd);
        await loadNodes(false);
      } catch (e) {
        msg.textContent = e.message;
        btnGen.disabled = false;
      }
    };
    body.append(btnGen, out, msg);
  });
}

async function loadNodes(liveGcp = true) {
  try {
    const endpoint = liveGcp ? '/api/status' : '/api/nodes';
    const d = await api(endpoint);
    state.nodes = d.nodes || [];
    if (d.cycle_key) {
      state.cycleKey = d.cycle_key;
      $('cycleBadge').textContent = '账期 ' + d.cycle_key + '（北京时间 1 日清零）';
      if (!$('cycleInput').value) $('cycleInput').value = d.cycle_key;
    }
    renderNodes();
  } catch (e) {
    $('nodesGrid').textContent = '';
    $('nodesGrid').append(el('div', 'card', '加载节点失败：' + e.message));
  }
}

function renderUsers() {
  const list = $('usersList');
  list.textContent = '';
  $('usersSummary').textContent = '当前账期：' + state.cycleKey + ' ｜ 共 ' + state.users.length + ' 位用户';

  if (state.users.length === 0) {
    list.append(el('div', 'card', '暂无用户，请点击右上角「+ 新增用户」。'));
    return;
  }

  for (const u of state.users) {
    const card = el('article', 'card');
    const head = el('div', 'user-header');
    const info = el('div');
    const titleRow = el('div', 'inline-form');
    titleRow.append(el('strong', '', u.name));
    titleRow.append(el('span', 'pill ' + (u.enabled && !u.expired ? 'ok' : 'err'), !u.enabled ? '已停用' : u.expired ? '已过期' : '正常'));
    if (u.note) titleRow.append(el('span', 'subtext', u.note));
    info.append(titleRow);
    const metaText = 'ID: ' + u.id + ' ｜ UUID: ' + u.uuid + (u.expire_at ? ' ｜ 到期: ' + fmtTime(u.expire_at) : ' ｜ 永不过期');
    info.append(el('div', 'subtext', metaText));

    const actions = el('div', 'inline-form');
    const btnQuotas = el('button', 'primary mini', '配置节点配额');
    const btnReset = el('button', 'mini', '重置凭证');
    const btnEdit = el('button', 'mini', '编辑');
    const btnToggle = el('button', 'mini', u.enabled ? '停用' : '启用');
    const btnDel = el('button', 'danger mini', '删除');
    actions.append(btnQuotas, btnReset, btnEdit, btnToggle, btnDel);
    head.append(info, actions);

    const msg = el('div', 'msg');
    const subUrl = location.origin + '/sub/' + u.sub_token;
    const clashUrl = subUrl + '?format=clash';
    const subBox = el('div', 'sub-box');
    subBox.append(el('span', 'label', '订阅链接：'));
    subBox.append(el('span', 'mono', subUrl));
    const btnCopySub = el('button', 'mini', '复制通用订阅');
    const btnCopyClash = el('button', 'mini', '复制 Clash 订阅');
    btnCopySub.onclick = () => copyText(subUrl, msg);
    btnCopyClash.onclick = () => copyText(clashUrl, msg);
    subBox.append(btnCopySub, btnCopyClash);

    const totalBox = el('div', 'box');
    const totalPct = u.total_quota_bytes > 0 ? Math.min(100, (u.total_used_bytes / u.total_quota_bytes) * 100) : 0;
    const tRow = el('div', 'row-between');
    tRow.append(
      el('strong', '', '本月总流量：' + fmtBytes(u.total_used_bytes)),
      el('span', 'subtext', '↑ ' + fmtBytes(u.total_upload_bytes) + ' / ↓ ' + fmtBytes(u.total_download_bytes) + ' ｜ 配额汇总 ' + fmtBytes(u.total_quota_bytes) + (u.has_unlimited ? ' (含不限节点按阈值计)' : '')),
    );
    const tBar = el('div', 'bar');
    const tFill = el('span');
    tFill.style.width = totalPct.toFixed(1) + '%';
    tFill.className = totalPct >= 95 ? 'danger' : totalPct >= 80 ? 'warn' : '';
    tBar.append(tFill);
    totalBox.append(tRow, tBar);

    const qGrid = el('div', 'quota-grid');
    for (const q of u.quotas || []) {
      const qi = el('div', 'quota-item');
      const qHead = el('div', 'row-between');
      qHead.append(el('strong', '', q.node_name || q.node_id));
      const statusText = !q.enabled ? '已禁用' : q.exceeded ? '已超额' : '放行中';
      const statusCls = !q.enabled ? '' : q.exceeded ? 'err' : 'ok';
      qHead.append(el('span', 'pill ' + statusCls, statusText));
      const qText = q.quota_bytes === null
        ? fmtBytes(q.used_bytes) + ' / 不限'
        : fmtBytes(q.used_bytes) + ' / ' + fmtBytes(q.quota_bytes);
      const qBar = el('div', 'bar');
      const qFill = el('span');
      const qPct = q.quota_bytes && q.quota_bytes > 0 ? Math.min(100, (q.used_bytes / q.quota_bytes) * 100) : 0;
      qFill.style.width = qPct.toFixed(1) + '%';
      qFill.className = q.exceeded ? 'danger' : qPct >= 80 ? 'warn' : '';
      qBar.append(qFill);
      qi.append(qHead, qBar, el('div', 'subtext', qText));
      qGrid.append(qi);
    }

    btnQuotas.onclick = () => openQuotaMatrixModal(u);
    btnReset.onclick = () => openResetModal(u);
    btnEdit.onclick = () => openEditUserModal(u);
    btnToggle.onclick = async () => {
      try {
        await api('/api/users/' + encodeURIComponent(u.id), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: !u.enabled }),
        });
        await loadUsers();
      } catch (e) {
        msg.textContent = e.message;
      }
    };
    btnDel.onclick = async () => {
      if (!confirm('确认删除用户「' + u.name + '」？其历史用量与配额将被清除，并在 60 秒内从节点剔除。')) return;
      try {
        await api('/api/users/' + encodeURIComponent(u.id), { method: 'DELETE' });
        await loadUsers();
      } catch (e) {
        msg.textContent = e.message;
      }
    };

    card.append(head, subBox, totalBox, qGrid, msg);
    list.append(card);
  }
}

async function loadUsers() {
  const cycle = $('cycleInput').value || state.cycleKey;
  const query = cycle ? '?cycle=' + encodeURIComponent(cycle) : '';
  try {
    const d = await api('/api/users' + query);
    state.users = d.users || [];
    if (d.cycle_key) state.cycleKey = d.cycle_key;
    if (d.nodes) {
      // merge basic node info if needed
    }
    renderUsers();
  } catch (e) {
    $('usersList').textContent = '';
    $('usersList').append(el('div', 'card', '加载用户失败：' + e.message));
  }
}

$('btnReloadUsers').onclick = loadUsers;

$('btnOpenCreateUser').onclick = () => {
  openModal('新增用户', (body) => {
    const form = el('form');
    const fName = el('div', 'field');
    fName.append(el('label', '', '用户名（不可重复）'));
    const inName = el('input'); inName.required = true; inName.placeholder = '例如：alice';
    fName.append(inName);

    const fNote = el('div', 'field');
    fNote.append(el('label', '', '备注'));
    const inNote = el('input'); inNote.placeholder = '可选，例如：手机+电脑';
    fNote.append(inNote);

    const fExp = el('div', 'field');
    fExp.append(el('label', '', '到期日期（可选，留空表示永不过期）'));
    const inExp = el('input'); inExp.type = 'date';
    fExp.append(inExp);

    const matrixTitle = el('div', 'label', '各节点月度配额（GiB，留空表示不限；取消勾选则禁止访问该节点）：');
    const inputs = [];
    const matrixBox = el('div', 'box');
    for (const n of state.nodes) {
      const row = el('div', 'matrix-row');
      const lbl = el('label');
      const chk = el('input'); chk.type = 'checkbox'; chk.checked = n.default_enabled !== false; chk.style.width = 'auto'; chk.style.marginRight = '6px';
      lbl.append(chk, document.createTextNode(n.name || n.id));
      const inGib = el('input'); inGib.type = 'number'; inGib.min = '0'; inGib.step = '0.1'; inGib.placeholder = '不限 (GiB)';
      row.append(lbl, el('span', 'subtext', n.id), inGib);
      matrixBox.append(row);
      inputs.push({ node_id: n.id, chk, inGib });
    }

    const msg = el('div', 'msg');
    const btn = el('button', 'primary', '创建用户并生成凭证');
    btn.type = 'submit';
    btn.style.marginTop = '14px';
    form.append(fName, fNote, fExp, matrixTitle, matrixBox, btn, msg);

    form.onsubmit = async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        const quotas = inputs.map((item) => ({
          node_id: item.node_id,
          enabled: item.chk.checked,
          quota_gib: item.inGib.value.trim() === '' ? null : Number(item.inGib.value),
        }));
        const expireAt = inExp.value ? Math.floor(new Date(inExp.value + 'T23:59:59+08:00').getTime() / 1000) : null;
        await api('/api/users', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: inName.value, note: inNote.value, expire_at: expireAt, quotas }),
        });
        closeModal();
        await loadUsers();
      } catch (err) {
        msg.textContent = err.message;
        btn.disabled = false;
      }
    };
    body.append(form);
  });
};

function openQuotaMatrixModal(u) {
  openModal('配置节点配额：' + u.name, (body) => {
    const form = el('form');
    body.append(el('p', 'subtext', '设置单个节点每月可用流量（单位 GiB，1 GiB = 1024³ 字节），留空表示不限。超额后该节点会在 60 秒内自动剔除该用户并从订阅中隐藏。'));
    const inputs = [];
    const box = el('div', 'box');
    for (const q of u.quotas || []) {
      const row = el('div', 'matrix-row');
      const lbl = el('label');
      const chk = el('input'); chk.type = 'checkbox'; chk.checked = Boolean(q.enabled); chk.style.width = 'auto'; chk.style.marginRight = '6px';
      lbl.append(chk, document.createTextNode(q.node_name || q.node_id));
      const used = el('span', 'subtext', '已用 ' + fmtBytes(q.used_bytes));
      const inGib = el('input');
      inGib.type = 'number'; inGib.min = '0'; inGib.step = '0.1';
      inGib.placeholder = '不限 (GiB)';
      inGib.value = q.quota_bytes === null ? '' : String((q.quota_bytes / GIB).toFixed(2).replace(/\.00$/, ''));
      row.append(lbl, used, inGib);
      box.append(row);
      inputs.push({ node_id: q.node_id, chk, inGib });
    }
    const msg = el('div', 'msg');
    const btn = el('button', 'primary', '保存配额');
    btn.type = 'submit';
    btn.style.marginTop = '14px';
    form.append(box, btn, msg);
    form.onsubmit = async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        const quotas = inputs.map((item) => ({
          node_id: item.node_id,
          enabled: item.chk.checked,
          quota_gib: item.inGib.value.trim() === '' ? null : Number(item.inGib.value),
        }));
        await api('/api/users/' + encodeURIComponent(u.id) + '/quotas', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ quotas }),
        });
        closeModal();
        await loadUsers();
      } catch (err) {
        msg.textContent = err.message;
        btn.disabled = false;
      }
    };
    body.append(form);
  });
}

function openResetModal(u) {
  openModal('重置用户凭证：' + u.name, (body) => {
    body.append(el('p', 'subtext', '重置 UUID 后，节点会在 60 秒内热更新放行清单（旧 UUID 断开，不影响历史已用流量）；重置订阅 Token 后旧订阅链接立即失效。'));
    const msg = el('div', 'msg');
    const row = el('div', 'controls');
    const b1 = el('button', '', '仅重置 UUID');
    const b2 = el('button', '', '仅重置订阅 Token');
    const b3 = el('button', 'danger', '同时重置 UUID 与 Token');
    const doReset = async (resetUuid, resetToken) => {
      b1.disabled = b2.disabled = b3.disabled = true;
      try {
        await api('/api/users/' + encodeURIComponent(u.id) + '/reset', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reset_uuid: resetUuid, reset_token: resetToken }),
        });
        closeModal();
        await loadUsers();
      } catch (e) {
        msg.textContent = e.message;
        b1.disabled = b2.disabled = b3.disabled = false;
      }
    };
    b1.onclick = () => doReset(true, false);
    b2.onclick = () => doReset(false, true);
    b3.onclick = () => doReset(true, true);
    row.append(b1, b2, b3);
    body.append(row, msg);
  });
}

function openEditUserModal(u) {
  openModal('编辑用户：' + u.name, (body) => {
    const form = el('form');
    const fName = el('div', 'field');
    fName.append(el('label', '', '用户名'));
    const inName = el('input'); inName.value = u.name; inName.required = true;
    fName.append(inName);

    const fNote = el('div', 'field');
    fNote.append(el('label', '', '备注'));
    const inNote = el('input'); inNote.value = u.note || '';
    fNote.append(inNote);

    const fExp = el('div', 'field');
    fExp.append(el('label', '', '到期日期（清空则永不过期）'));
    const inExp = el('input'); inExp.type = 'date';
    if (u.expire_at) {
      inExp.value = new Date(Number(u.expire_at) * 1000).toISOString().slice(0, 10);
    }
    fExp.append(inExp);

    const msg = el('div', 'msg');
    const btn = el('button', 'primary', '保存修改');
    btn.type = 'submit';
    form.append(fName, fNote, fExp, btn, msg);
    form.onsubmit = async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        const expireAt = inExp.value ? Math.floor(new Date(inExp.value + 'T23:59:59+08:00').getTime() / 1000) : null;
        await api('/api/users/' + encodeURIComponent(u.id), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: inName.value, note: inNote.value, expire_at: expireAt }),
        });
        closeModal();
        await loadUsers();
      } catch (err) {
        msg.textContent = err.message;
        btn.disabled = false;
      }
    };
    body.append(form);
  });
}

async function loadAudit() {
  try {
    const d = await api('/api/audit');
    const tb = $('auditBody');
    tb.textContent = '';
    for (const row of d.logs || []) {
      const tr = el('tr');
      tr.append(
        el('td', 'subtext', fmtTime(row.created_at)),
        el('td', '', row.actor || '—'),
        el('td', '', row.action || '—'),
        el('td', '', row.target || '—'),
        el('td', 'subtext', row.detail || '—'),
        el('td', 'subtext', row.ip || '—'),
      );
      tb.append(tr);
    }
  } catch (e) {
    $('auditBody').textContent = '';
    const tr = el('tr');
    const td = el('td', '', '加载失败：' + e.message);
    td.colSpan = 6;
    tr.append(td);
    $('auditBody').append(tr);
  }
}

$('btnReloadAudit').onclick = loadAudit;
$('btnRefreshAll').onclick = async () => {
  await loadNodes(true);
  if (state.activeTab === 'users') await loadUsers();
  if (state.activeTab === 'audit') await loadAudit();
};

loadNodes(true);
</script>
</body>
</html>`;

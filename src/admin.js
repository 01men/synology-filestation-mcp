// Token 管理界面与 API：/admin（HTML）+ /admin/api/tokens（REST）
// 鉴权：Authorization: Bearer <ADMIN_TOKEN>；未设置 ADMIN_TOKEN 时管理界面不挂载
const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>NAS-MCP 令牌管理</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 900px; margin: 2rem auto; padding: 0 1rem; color: #222; }
  h1 { font-size: 1.3rem; }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0; }
  th, td { border: 1px solid #ccc; padding: 6px 10px; text-align: left; font-size: 14px; }
  th { background: #f0f4e8; }
  td.tok { font-family: monospace; font-size: 12px; word-break: break-all; }
  input, select { padding: 6px; font-size: 14px; }
  button { padding: 6px 14px; cursor: pointer; }
  .del { color: #b00; }
  #msg { margin: 0.5rem 0; min-height: 1.2em; color: #080; white-space: pre-wrap; }
  #msg.err { color: #b00; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 1rem 0; }
  label { font-size: 14px; }
</style>
</head>
<body>
<h1>NAS-MCP 令牌管理</h1>
<div class="row" id="login">
  <label>ADMIN_TOKEN：<input id="adm" type="password" size="50" placeholder="粘贴管理员令牌"></label>
  <button onclick="saveAdm()">登录</button>
</div>
<div id="msg"></div>
<div id="main" style="display:none">
  <h2 style="font-size:1.05rem">新增令牌</h2>
  <div class="row">
    <label>成员/部门：<input id="name" placeholder="如：财务部-张三"></label>
    <label>绑定 NAS：<select id="nasip"><option value="">（不绑定，客户端用 X-NAS-IP 自选）</option></select></label>
    <button onclick="add()">生成令牌</button>
  </div>
  <h2 style="font-size:1.05rem">已有令牌</h2>
  <table>
    <thead><tr><th>成员/部门</th><th>绑定 NAS</th><th>Token</th><th>创建时间</th><th></th></tr></thead>
    <tbody id="rows"></tbody>
  </table>
</div>
<script>
let adm = localStorage.getItem('adm') || '';
if (adm) { document.getElementById('adm').value = adm; boot(); }
function saveAdm() { adm = document.getElementById('adm').value.trim(); localStorage.setItem('adm', adm); boot(); }
function msg(t, err) { const m = document.getElementById('msg'); m.textContent = t; m.className = err ? 'err' : ''; }
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + adm } });
  if (r.status === 401) { msg('ADMIN_TOKEN 不正确', true); document.getElementById('main').style.display = 'none'; throw new Error('401'); }
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || r.status); }
  return r.json();
}
async function boot() {
  try {
    const [tokens, devs] = await Promise.all([api('/admin/api/tokens'), api('/admin/api/nas')]);
    document.getElementById('main').style.display = 'block'; msg('');
    const sel = document.getElementById('nasip'); const cur = sel.value;
    sel.innerHTML = '<option value="">（不绑定，客户端用 X-NAS-IP 自选）</option>' +
      devs.map(d => '<option value="' + d.ip + '">' + d.name + ' (' + d.ip + ')</option>').join('');
    sel.value = cur;
    document.getElementById('rows').innerHTML = tokens.map(t =>
      '<tr><td>' + esc(t.name) + '</td><td>' + esc(t.nasIp || '—') + '</td><td class="tok">' + t.token +
      ' <button onclick="navigator.clipboard.writeText(\\'' + t.token + '\\')">复制</button></td>' +
      '<td>' + new Date(t.createdAt).toLocaleString() + '</td>' +
      '<td><button class="del" onclick="del(\\'' + t.token + '\\')">删除</button></td></tr>').join('');
  } catch (e) { if (e.message !== '401') msg(e.message, true); }
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
async function add() {
  try {
    const t = await api('/admin/api/tokens', { method: 'POST', body: JSON.stringify({ name: document.getElementById('name').value, nasIp: document.getElementById('nasip').value || null }) });
    msg('已生成令牌（请复制给成员）：\\n' + t.token);
    document.getElementById('name').value = '';
    boot();
  } catch (e) { msg(e.message, true); }
}
async function del(tok) {
  if (!confirm('确认删除该令牌？持有它的客户端将立即无法访问。')) return;
  try { await api('/admin/api/tokens/' + tok, { method: 'DELETE' }); msg('已删除'); boot(); }
  catch (e) { msg(e.message, true); }
}
</script>
</body>
</html>`;

/**
 * 挂载管理界面与 API
 * @param {import('express').Express} app
 * @param {object} opts
 * @param {string} opts.adminToken
 * @param {import('./tokens.js').TokenStore} opts.store
 * @param {() => Array<{name:string, ip:string}>} opts.listNas
 */
export function registerAdmin(app, { adminToken, store, listNas }) {
  if (!adminToken) return;

  app.use('/admin', (req, res, next) => {
    if (req.path === '/' || req.path === '') return next(); // 页面本身不鉴权，API 才鉴权
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (token !== adminToken) return res.status(401).json({ error: 'unauthorized' });
    next();
  });

  app.get('/admin', (_req, res) => res.type('html').send(PAGE));

  app.get('/admin/api/nas', (_req, res) => res.json(listNas()));

  app.get('/admin/api/tokens', (_req, res) => res.json(store.list()));

  app.post('/admin/api/tokens', (req, res) => {
    const { name, nasIp } = req.body || {};
    if (nasIp && !listNas().some((d) => d.ip === nasIp)) {
      return res.status(400).json({ error: `unknown nasIp: ${nasIp}` });
    }
    res.status(201).json(store.create({ name, nasIp }));
  });

  app.delete('/admin/api/tokens/:token', (req, res) => {
    if (!store.remove(req.params.token)) {
      return res.status(404).json({ error: 'token not found' });
    }
    res.json({ ok: true });
  });
}

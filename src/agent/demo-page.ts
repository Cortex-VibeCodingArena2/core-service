// Page de démo locale (GET /demo, désactivée si NODE_ENV=production) : discuter avec l'agent,
// voir les outils appelés, les sources citées et les compteurs du cache. Le vrai front est ailleurs.
export const DEMO_PAGE = String.raw`<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cortex — démo de l'agent</title>
<style>
  :root { --bg:#f6f5f2; --card:#fff; --ink:#1d1d1f; --muted:#6b6b70; --line:#e4e2dc; --accent:#3d5afe; --ok:#1b8a5a; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--ink); }
  header { padding:14px 24px; border-bottom:1px solid var(--line); display:flex; gap:16px; align-items:center; background:var(--card); }
  header h1 { font-size:17px; margin:0; } header span { color:var(--muted); font-size:13px; }
  main { display:grid; grid-template-columns: minmax(0,1fr) 340px; gap:20px; padding:20px 24px; max-width:1300px; margin:auto; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px; }
  #log { min-height:50vh; display:flex; flex-direction:column; gap:14px; }
  .msg.user { align-self:flex-end; background:#eef1ff; border-radius:10px; padding:8px 12px; max-width:80%; }
  .msg.bot { line-height:1.55; } .msg.bot table { border-collapse:collapse; margin:8px 0; font-size:13px; }
  .msg.bot td, .msg.bot th { border:1px solid var(--line); padding:4px 8px; vertical-align:top; text-align:left; }
  .cite { color:var(--accent); font-weight:600; font-size:12px; text-decoration:none; }
  .tools { color:var(--muted); font-size:12.5px; font-family:ui-monospace, Consolas, monospace; }
  .meta { color:var(--muted); font-size:12.5px; } .meta b.ok { color:var(--ok); }
  .sources { margin:6px 0 0; padding-left:18px; font-size:13px; }
  form { display:flex; gap:8px; margin-top:14px; }
  input, select, button { font:inherit; padding:9px 12px; border:1px solid var(--line); border-radius:8px; background:#fff; }
  input#q { flex:1; } button { background:var(--accent); color:#fff; border-color:var(--accent); cursor:pointer; }
  button:disabled { opacity:.5; cursor:default; } button.ghost { background:#fff; color:var(--ink); border-color:var(--line); }
  .chips { display:flex; flex-wrap:wrap; gap:6px; margin-top:10px; } .chips button { font-size:12.5px; padding:5px 10px; }
  aside h2 { font-size:14px; margin:0 0 10px; } dl { display:grid; grid-template-columns:1fr auto; gap:4px 12px; margin:0; font-size:13.5px; }
  dt { color:var(--muted); } dd { margin:0; font-variant-numeric:tabular-nums; text-align:right; }
  aside .card + .card { margin-top:16px; }
  @media (max-width: 900px) { main { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<header><h1>Cortex · agent</h1><span>démo locale du core-service — POST /chat en SSE</span></header>
<main>
  <section class="card">
    <div id="log"></div>
    <form id="f">
      <select id="user" title="Utilisateur (x-user-id)"></select>
      <input id="q" placeholder="Pose une question…" autocomplete="off" required>
      <button id="send" disabled>Envoyer</button>
      <button type="button" class="ghost" id="reset" title="Nouvelle conversation">↺</button>
    </form>
    <div class="chips" id="chips"></div>
  </section>
  <aside>
    <div class="card"><h2>Coûts et cache</h2><dl id="costs"></dl></div>
    <div class="card"><h2>Conversation</h2><dl id="conv"></dl></div>
  </aside>
</main>
<script src="/demo.js" defer></script>
</body>
</html>`;

export const DEMO_SCRIPT = String.raw`const examples = [
  'Comment on déploie la facturation ?',
  'Quelle est la situation de la trésorerie ?',
  'Combien de temps on garde les CV ?',
  'Que se passe-t-il si Marc Lefèvre est absent ?',
  'Tâche TECH-042 : documenter l’API SEPA',
  'Combien nous coûte Cortex et combien le cache fait-il économiser ?',
];
const $ = (id) => document.getElementById(id);
let history = [], skills = [];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
const safeUrl = (value) => {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; }
  catch { return null; }
};

function md(text) {
  const lines = esc(text).split('\n'); const out = []; let table = null;
  const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/_(.+?)_/g, '<i>$1</i>').replace(/\x60(.+?)\x60/g, '<code>$1</code>')
    .replace(/\[(S\d+)\]/g, '<a class="cite" href="#src-$1">[$1]</a>');
  for (const line of lines) {
    if (/^\s*\|/.test(line)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      table ??= []; table.push(cells); continue;
    }
    if (table) { out.push('<table>' + table.map((r, i) => '<tr>' + r.map((c) => i ? '<td>' + c + '</td>' : '<th>' + c + '</th>').join('') + '</tr>').join('') + '</table>'); table = null; }
    if (/^#{1,6} /.test(line)) out.push('<p><b>' + inline(line.replace(/^#+ /, '')) + '</b></p>');
    else if (/^\s*[-*] /.test(line)) out.push('<div>• ' + inline(line.replace(/^\s*[-*] /, '')) + '</div>');
    else if (/^-{3,}$/.test(line.trim())) out.push('<hr style="border:0;border-top:1px solid var(--line)">');
    else if (line.trim()) out.push('<p style="margin:4px 0">' + inline(line) + '</p>');
  }
  if (table) out.push('<table>' + table.map((r, i) => '<tr>' + r.map((c) => i ? '<td>' + c + '</td>' : '<th>' + c + '</th>').join('') + '</tr>').join('') + '</table>');
  return out.join('');
}

function row(dl, pairs) { dl.innerHTML = pairs.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join(''); }
const n = (x) => Number(x).toLocaleString('fr-FR');
const euro = (x) => Number(x).toLocaleString('fr-FR', { minimumFractionDigits: 4, maximumFractionDigits: 4 }) + ' €';
async function refreshCosts() {
  const c = await (await fetch('/insights/costs')).json();
  row($('costs'), [
    ['Requêtes /chat', n(c.requests.chat)], ['Appels au modèle', n(c.requests.llmCalls)],
    ['Réponses servies par le cache', n(c.requests.answeredFromCache)],
    ['Tokens d\'entrée', n(c.tokens.prompt)], ['dont servis par le cache de prompt', n(c.tokens.servedByPromptCache)],
    ['Tokens de sortie', n(c.tokens.completion)], ['Tokens évités (cache de réponses)', n(c.tokens.savedByAnswerCache)],
    ['Dépensé', euro(c.cost.spent)], ['Économisé (prompt)', euro(c.cost.savedByPromptCache)],
    ['Économisé (réponses)', euro(c.cost.savedByAnswerCache)], ['Sans cache', euro(c.cost.wouldHaveSpent)],
  ]);
  row($('conv'), [['Messages', n(history.length)], ['Skills chargés', skills.length ? skills.join(', ') : '—']]);
}

function add(cls, html) { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; $('log').append(d); d.scrollIntoView({ block: 'end' }); return d; }

async function ask(question) {
  if (!$('user').value || $('send').disabled) return;
  $('send').disabled = true;
  add('user', esc(question));
  const bot = add('bot', ''); const tools = document.createElement('div'); tools.className = 'tools';
  const body = document.createElement('div'); const meta = document.createElement('div'); meta.className = 'meta';
  bot.append(tools, body, meta);
  let text = '';
  const started = performance.now();
  try {
    const res = await fetch('/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-id': $('user').value },
      body: JSON.stringify({ messages: [...history, { role: 'user', content: question }], skills }) });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + await res.text());
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1]; if (!data) continue;
        const j = JSON.parse(data);
        if (ev === 'delta') { text += j.text; body.innerHTML = md(text); }
        else if (ev === 'tool') tools.innerHTML += '⚙ ' + esc(j.name) + ' — ' + esc(j.summary) + '<br>';
        else if (ev === 'error') body.innerHTML += '<p style="color:#c00">Erreur : ' + esc(j.error) + '</p>';
        else if (ev === 'done') {
          skills = j.skills;
          history.push({ role: 'user', content: question }, { role: 'assistant', content: text });
          const secs = ((performance.now() - started) / 1000).toFixed(1);
          meta.innerHTML = (j.cached ? '<b class="ok">⚡ servie par le cache de réponses</b> · ' : '') +
            secs + ' s · ' + n(j.usage.llmCalls) + ' appel(s) · ' + n(j.usage.promptTokens) + ' tokens d\'entrée (' + n(j.usage.cachedTokens) + ' en cache) · ' + n(j.usage.completionTokens) + ' de sortie' +
            (j.skills.length ? ' · skills : ' + esc(j.skills.join(', ')) : '') +
            '<ol class="sources">' + j.sources.map((s) => {
              const url = safeUrl(s.url), id = esc(s.id), title = esc(s.title || s.documentKey);
              return '<li id="src-' + id + '"><b>[' + id + ']</b> ' +
                (url ? '<a href="' + esc(url) + '" target="_blank" rel="noreferrer">' + title + '</a>' : title) +
                ' <span class="meta">' + esc(s.contentType) + (s.author ? ' · ' + esc(s.author) : '') + ' · ' + esc(s.timestamp.slice(0, 10)) + '</span></li>';
            }).join('') + '</ol>';
        }
      }
    }
  } catch (e) { body.innerHTML += '<p style="color:#c00">' + esc(String(e)) + '</p>'; }
  $('send').disabled = false; refreshCosts();
}

$('f').addEventListener('submit', (e) => { e.preventDefault(); const q = $('q').value.trim(); if (q) { $('q').value = ''; ask(q); } });
$('reset').addEventListener('click', () => { history = []; skills = []; $('log').innerHTML = ''; refreshCosts(); });
$('user').addEventListener('change', () => $('reset').click());
for (const ex of examples) { const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost'; b.textContent = ex; b.onclick = () => ask(ex); $('chips').append(b); }
async function loadDemoUsers() {
  try {
    const response = await fetch('/demo/users');
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const users = await response.json();
    for (const { id, label } of users) $('user').append(new Option(label, id));
    $('send').disabled = !$('user').value;
  } catch { $('log').textContent = 'Les comptes de démonstration sont indisponibles.'; }
}
loadDemoUsers();
refreshCosts();`;

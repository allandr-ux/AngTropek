/**
 * Self-contained local Web Dashboard HTML/CSS/JS served at GET /.
 * Provides OmniRoute-style management of Gemini & AI Studio key pools,
 * Claude Desktop model mappings, client connection snippets, and live request logs.
 */

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AngTropek Local AI Gateway</title>
  <style>
    :root {
      --bg: #0b0e14;
      --panel: #131822;
      --panel-2: #19202e;
      --border: #263042;
      --text: #e6edf7;
      --muted: #8b98b1;
      --accent: #4f8cff;
      --green: #34d399;
      --amber: #fbbf24;
      --red: #f87171;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap {
      max-width: 1120px;
      margin: 0 auto;
      padding: 24px 18px 64px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 20px;
    }
    h1 { font-size: 20px; margin: 0; display: flex; align-items: center; gap: 10px; }
    .pill {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(52, 211, 153, 0.14);
      color: var(--green);
      border: 1px solid rgba(52, 211, 153, 0.3);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 16px;
      margin-bottom: 16px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .card h2 {
      font-size: 14px;
      margin: 0 0 12px;
      color: var(--text);
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .muted { color: var(--muted); font-size: 12px; }
    .mono { font-family: var(--mono); font-size: 12px; }
    .row { display: flex; gap: 8px; align-items: center; }
    input, select, button {
      font-family: inherit;
      font-size: 13px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--panel-2);
      color: var(--text);
      padding: 8px 10px;
    }
    input { width: 100%; }
    button {
      cursor: pointer;
      white-space: nowrap;
      font-weight: 500;
    }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }
    button.danger {
      color: var(--red);
      border-color: rgba(248, 113, 113, 0.35);
    }
    button.sm { padding: 4px 8px; font-size: 12px; }
    .key-list { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
    .key-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      background: var(--panel-2);
      border: 1px solid var(--border);
      border-radius: 8px;
    }
    .badge {
      font-size: 11px;
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--border);
    }
    .badge.ok { color: var(--green); border-color: rgba(52, 211, 153, 0.35); }
    .badge.cool { color: var(--amber); border-color: rgba(251, 191, 36, 0.35); }
    .badge.off { color: var(--muted); }
    .tabs { display: flex; gap: 6px; margin-bottom: 10px; flex-wrap: wrap; }
    .tab { padding: 5px 10px; font-size: 12px; background: var(--panel-2); }
    .tab.active { background: var(--accent); border-color: var(--accent); color: #fff; }
    pre {
      margin: 0;
      padding: 10px;
      background: #090c11;
      border: 1px solid var(--border);
      border-radius: 8px;
      font-family: var(--mono);
      font-size: 12px;
      overflow-x: auto;
      white-space: pre-wrap;
    }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td {
      text-align: left;
      padding: 8px 6px;
      border-bottom: 1px solid var(--border);
    }
    th { color: var(--muted); font-weight: 500; }
    .status-200 { color: var(--green); }
    .status-429 { color: var(--amber); }
    .status-err { color: var(--red); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>AngTropek AI Gateway <span class="pill">Local OmniRoute Mode</span></h1>
        <div class="muted" id="configPath"></div>
      </div>
      <div class="row">
        <button class="sm" onclick="refreshAll()">Refresh</button>
      </div>
    </header>

    <div class="grid">
      <div class="card">
        <h2>Gateway Endpoint &amp; Key</h2>
        <div class="muted" style="margin-bottom:6px">Base URL</div>
        <div class="row" style="margin-bottom:12px">
          <input id="baseUrl" readonly class="mono" />
          <button onclick="copyText('baseUrl')">Copy</button>
        </div>
        <div class="muted" style="margin-bottom:6px">Gateway API Key (for all clients)</div>
        <div class="row">
          <input id="gwKey" type="password" readonly class="mono" />
          <button onclick="toggleGwKey()">Show</button>
          <button onclick="copyText('gwKey')">Copy</button>
          <button class="danger" onclick="rotateGwKey()">Rotate</button>
        </div>
      </div>

      <div class="card">
        <h2>Claude Desktop Aliases &amp; 429 Fallback</h2>
        <div class="grid" style="grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
          <div>
            <div class="muted">claude-opus-*</div>
            <input id="aliasOpus" class="mono" />
          </div>
          <div>
            <div class="muted">claude-sonnet-*</div>
            <input id="aliasSonnet" class="mono" />
          </div>
          <div>
            <div class="muted">claude-haiku-*</div>
            <input id="aliasHaiku" class="mono" />
          </div>
          <div>
            <div class="muted">Auto Cycle &amp; 429 Fallback Models</div>
            <input id="fallbackModels" class="mono" />
          </div>
        </div>
        <button class="primary" onclick="saveSettings()">Save Mappings</button>
      </div>
    </div>

    <div class="grid">
      <div class="card">
        <h2>Google Gemini Key Pool <span class="muted" id="geminiCount"></span></h2>
        <form class="row" onsubmit="addKey(event, 'gemini')">
          <input id="geminiLabel" placeholder="Label (optional)" style="max-width:130px" />
          <input id="geminiKeyInput" placeholder="AIza..." required class="mono" />
          <button class="primary" type="submit">Add</button>
        </form>
        <div class="key-list" id="geminiKeys"></div>
      </div>

      <div class="card">
        <h2>Google AI Studio Key Pool <span class="muted" id="aistudioCount"></span></h2>
        <form class="row" onsubmit="addKey(event, 'aistudio')">
          <input id="aistudioLabel" placeholder="Label (optional)" style="max-width:130px" />
          <input id="aistudioKeyInput" placeholder="AIza..." required class="mono" />
          <button class="primary" type="submit">Add</button>
        </form>
        <div class="key-list" id="aistudioKeys"></div>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <h2>
        Gemini CLI OAuth Pool (Separate Free Quota)
        <span class="row">
          <span class="muted" id="oauthCount"></span>
          <button class="sm" onclick="importGeminiCli()">Import ~/.gemini/oauth_creds.json</button>
        </span>
      </h2>
      <div class="muted" style="margin-bottom:10px">
        Add multiple Google accounts for separate free quotas. Click <strong>Open Google Sign-In</strong>, log in, and either let it auto-connect or paste the callback URL / auth code / <span class="mono">oauth_creds.json</span> below.
      </div>
      <div class="grid" style="grid-template-columns:1fr 1fr 1fr auto;gap:8px;margin-bottom:8px">
        <input id="oauthClientId" placeholder="Google OAuth Client ID (auto-filled if set)" class="mono" />
        <input id="oauthClientSecret" type="password" placeholder="Client Secret (optional)" class="mono" />
        <input id="oauthLabel" placeholder="Account label (optional)" />
        <button class="primary" type="button" onclick="openGoogleSignIn()">Open Google Sign-In</button>
      </div>
      <form class="row" onsubmit="exchangeOAuth(event)" style="margin-bottom:8px">
        <input id="oauthPasteInput" placeholder="Paste redirect URL, auth code, or oauth_creds.json string..." class="mono" required />
        <button class="primary" type="submit">Connect Account</button>
      </form>
      <div id="oauthMsg" class="muted" style="margin-bottom:8px"></div>
      <div class="key-list" id="oauthList"></div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <h2>Quick Connect</h2>
      <div class="tabs">
        <button class="tab active" onclick="showTab('claude', this)">Claude Desktop</button>
        <button class="tab" onclick="showTab('dsh', this)">DeepSeek Harness (dsh)</button>
        <button class="tab" onclick="showTab('ide', this)">Cursor / Cline / OpenAI IDEs</button>
      </div>
      <pre id="snippetBox"></pre>
    </div>

    <div class="card">
      <h2>
        Live Request &amp; Failover Log
        <span class="row">
          <button class="sm danger" onclick="clearLogs()">Clear</button>
        </span>
      </h2>
      <div style="overflow-x:auto">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Protocol</th>
              <th>Provider</th>
              <th>Key</th>
              <th>Model</th>
              <th>Status</th>
              <th>Latency</th>
              <th>Failovers</th>
            </tr>
          </thead>
          <tbody id="logsBody"></tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    let state = null;
    let activeTab = 'claude';

    function originUrl() {
      return window.location.origin;
    }

    function copyText(id) {
      const el = document.getElementById(id);
      navigator.clipboard.writeText(el.value);
    }

    function toggleGwKey() {
      const el = document.getElementById('gwKey');
      el.type = el.type === 'password' ? 'text' : 'password';
    }

    function renderSnippet() {
      const origin = originUrl();
      const key = state?.gatewayKeys?.[0] || '<GATEWAY_API_KEY>';
      const box = document.getElementById('snippetBox');
      if (activeTab === 'claude') {
        box.textContent =
          '1. Help -> Troubleshooting -> Enable Developer Mode\\n' +
          '2. Developer -> Configure Third-Party Inference...\\n' +
          '   - Inference Provider: Gateway\\n' +
          '   - Credential kind: Static API key\\n' +
          '   - Gateway base URL (Gemini pool):    ' + origin + '/gemini\\n' +
          '   - Gateway base URL (AI Studio pool): ' + origin + '/aistudio\\n' +
          '   - Gateway API key: ' + key + '\\n' +
          '   - Auth scheme: Bearer\\n' +
          '3. Test Connection -> Apply Changes -> Restart Claude Desktop';
      } else if (activeTab === 'dsh') {
        box.textContent =
          'Settings -> Models -> Add custom provider:\\n' +
          '  - OpenAI Chat Completions Base URL: ' + origin + '/v1\\n' +
          '  - Gemini API Base URL:              ' + origin + '/v1beta\\n' +
          '  - API Key:                          ' + key + '\\n' +
          '  (Use /gemini/v1 or /aistudio/v1 to pin a specific quota)';
      } else {
        box.textContent =
          'OpenAI-compatible Base URL: ' + origin + '/v1\\n' +
          'API Key:                    ' + key + '\\n' +
          'Auto-cycle Models:          auto, gemini/auto, aistudio/auto';
      }
    }

    function showTab(tab, btn) {
      activeTab = tab;
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderSnippet();
    }

    function renderKeyPool(provider, items) {
      const container = document.getElementById(provider + 'Keys');
      const countEl = document.getElementById(provider + 'Count');
      const enabledCount = items.filter(k => k.enabled).length;
      countEl.textContent = enabledCount + ' active / ' + items.length + ' total';

      if (items.length === 0) {
        container.innerHTML = '<div class="muted">No keys added yet.</div>';
        return;
      }

      container.innerHTML = items.map(k => {
        const badge = !k.enabled
          ? '<span class="badge off">Disabled</span>'
          : k.cooldownSec > 0
            ? '<span class="badge cool">429 Cooldown (' + k.cooldownSec + 's)</span>'
            : '<span class="badge ok">Ready</span>';
        return (
          '<div class="key-item">' +
            '<div>' +
              '<div><strong>' + k.label + '</strong> ' + badge + '</div>' +
              '<div class="mono muted">' + k.maskedKey + '</div>' +
            '</div>' +
            '<div class="row">' +
              '<button class="sm" onclick="toggleKey(\\'' + provider + '\\', \\'' + k.id + '\\', ' + (!k.enabled) + ')">' +
                (k.enabled ? 'Disable' : 'Enable') +
              '</button>' +
              '<button class="sm danger" onclick="deleteKey(\\'' + provider + '\\', \\'' + k.id + '\\')">Delete</button>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    }

    function renderLogs(logs) {
      const body = document.getElementById('logsBody');
      if (!logs || logs.length === 0) {
        body.innerHTML = '<tr><td colspan="8" class="muted">No requests yet.</td></tr>';
        return;
      }
      body.innerHTML = logs.map(l => {
        const cls = l.status >= 200 && l.status < 300 ? 'status-200' : l.status === 429 ? 'status-429' : 'status-err';
        const time = l.timestamp.slice(11, 19);
        return (
          '<tr>' +
            '<td class="mono muted">' + time + '</td>' +
            '<td>' + l.protocol + '</td>' +
            '<td>' + l.provider + '</td>' +
            '<td class="mono muted">' + l.keyMask + '</td>' +
            '<td class="mono">' + l.upstreamModel + '</td>' +
            '<td class="' + cls + '"><strong>' + l.status + '</strong></td>' +
            '<td class="mono">' + l.durationMs + 'ms</td>' +
            '<td>' + (l.failovers > 0 ? l.failovers + 'x' : '-') + '</td>' +
          '</tr>'
        );
      }).join('');
    }

    async function refreshAll() {
      const res = await fetch('/api/admin/state');
      state = await res.json();
      document.getElementById('baseUrl').value = originUrl();
      document.getElementById('gwKey').value = state.gatewayKeys[0] || '';
      document.getElementById('configPath').textContent = 'Config: ' + state.configPath;
      document.getElementById('aliasOpus').value = state.claudeAliases.opus;
      document.getElementById('aliasSonnet').value = state.claudeAliases.sonnet;
      document.getElementById('aliasHaiku').value = state.claudeAliases.haiku;
      document.getElementById('fallbackModels').value = state.freeTierFallbackModels.join(', ');
      if (state.oauthClient?.clientId && !document.getElementById('oauthClientId').value) {
        document.getElementById('oauthClientId').value = state.oauthClient.clientId;
      }
      renderKeyPool('gemini', state.providers.gemini);
      renderKeyPool('aistudio', state.providers.aistudio);
      renderOAuthPool(state.providers.geminiOAuth || []);
      renderLogs(state.logs);
      renderSnippet();
    }

    function renderOAuthPool(items) {
      const container = document.getElementById('oauthList');
      const countEl = document.getElementById('oauthCount');
      const enabledCount = items.filter(a => a.enabled).length;
      countEl.textContent = enabledCount + ' active / ' + items.length + ' total';

      if (items.length === 0) {
        container.innerHTML = '<div class="muted">No Gemini CLI OAuth accounts imported yet.</div>';
        return;
      }

      container.innerHTML = items.map(a => {
        const badge = !a.enabled
          ? '<span class="badge off">Disabled</span>'
          : a.cooldownSec > 0
            ? '<span class="badge cool">429 Cooldown (' + a.cooldownSec + 's)</span>'
            : '<span class="badge ok">Ready</span>';
        return (
          '<div class="key-item">' +
            '<div>' +
              '<div><strong>' + a.label + '</strong> ' + badge + '</div>' +
              '<div class="mono muted">Project: ' + a.projectId + '</div>' +
            '</div>' +
            '<div class="row">' +
              '<button class="sm" onclick="toggleOAuth(\\'' + a.id + '\\', ' + (!a.enabled) + ')">' +
                (a.enabled ? 'Disable' : 'Enable') +
              '</button>' +
              '<button class="sm danger" onclick="deleteOAuth(\\'' + a.id + '\\')">Delete</button>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    }

    let lastOAuthState = '';

    async function openGoogleSignIn() {
      const msgEl = document.getElementById('oauthMsg');
      const res = await fetch('/api/admin/gemini-oauth/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: document.getElementById('oauthClientId').value.trim(),
          clientSecret: document.getElementById('oauthClientSecret').value.trim(),
          label: document.getElementById('oauthLabel').value.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        msgEl.textContent = data.error || 'Could not start OAuth flow.';
        msgEl.style.color = 'var(--red)';
        return;
      }
      lastOAuthState = data.state;
      msgEl.textContent = 'Opened Google Sign-In tab. Complete login, or paste the redirect URL/code below.';
      msgEl.style.color = 'var(--muted)';
      window.open(data.authUrl, '_blank', 'noopener');
    }

    async function exchangeOAuth(e) {
      e.preventDefault();
      const msgEl = document.getElementById('oauthMsg');
      const inputEl = document.getElementById('oauthPasteInput');
      const res = await fetch('/api/admin/gemini-oauth/exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input: inputEl.value,
          state: lastOAuthState || undefined,
          label: document.getElementById('oauthLabel').value.trim(),
          clientId: document.getElementById('oauthClientId').value.trim(),
          clientSecret: document.getElementById('oauthClientSecret').value.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        msgEl.textContent = data.error || 'Failed to connect account.';
        msgEl.style.color = 'var(--red)';
        return;
      }
      inputEl.value = '';
      document.getElementById('oauthLabel').value = '';
      msgEl.textContent = 'Connected account: ' + data.label;
      msgEl.style.color = 'var(--green)';
      await refreshAll();
    }

    window.addEventListener('message', (ev) => {
      if (ev.data?.type === 'angtropek-oauth-done') {
        refreshAll();
      }
    });

    async function importGeminiCli() {
      const msgEl = document.getElementById('oauthMsg');
      const res = await fetch('/api/admin/gemini-oauth/import', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        msgEl.textContent = data.error || 'Import failed.';
        msgEl.style.color = 'var(--red)';
        return;
      }
      msgEl.textContent = 'Imported Gemini CLI OAuth credentials!';
      msgEl.style.color = 'var(--green)';
      await refreshAll();
    }

    async function toggleOAuth(id, enabled) {
      await fetch('/api/admin/gemini-oauth/' + id, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      await refreshAll();
    }

    async function deleteOAuth(id) {
      await fetch('/api/admin/gemini-oauth/' + id, { method: 'DELETE' });
      await refreshAll();
    }

    async function addKey(e, provider) {
      e.preventDefault();
      const keyEl = document.getElementById(provider + 'KeyInput');
      const labelEl = document.getElementById(provider + 'Label');
      await fetch('/api/admin/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider, key: keyEl.value, label: labelEl.value }),
      });
      keyEl.value = '';
      labelEl.value = '';
      await refreshAll();
    }

    async function toggleKey(provider, id, enabled) {
      await fetch('/api/admin/keys/' + provider + '/' + id, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      await refreshAll();
    }

    async function deleteKey(provider, id) {
      await fetch('/api/admin/keys/' + provider + '/' + id, { method: 'DELETE' });
      await refreshAll();
    }

    async function saveSettings() {
      const fallbackModels = document.getElementById('fallbackModels').value
        .split(',').map(s => s.trim()).filter(Boolean);
      await fetch('/api/admin/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          claudeAliases: {
            opus: document.getElementById('aliasOpus').value.trim(),
            sonnet: document.getElementById('aliasSonnet').value.trim(),
            haiku: document.getElementById('aliasHaiku').value.trim(),
          },
          freeTierFallbackModels: fallbackModels,
        }),
      });
      await refreshAll();
    }

    async function rotateGwKey() {
      if (!confirm('Generate a new gateway key? Existing clients will need the new key.')) return;
      await fetch('/api/admin/gateway-key/rotate', { method: 'POST' });
      await refreshAll();
    }

    async function clearLogs() {
      await fetch('/api/admin/logs', { method: 'DELETE' });
      await refreshAll();
    }

    refreshAll();
    setInterval(refreshAll, 4000);
  </script>
</body>
</html>`;

const API = (window.MULTIGMAIL_CONFIG?.apiBase || "").replace(/\/$/, "");
const $ = (id) => document.getElementById(id);
let accounts = [];
let activeAccountId = "all";
let currentView = "inbox";
let currentMessage = null;
let cachedMessages = [];

async function api(path, options = {}) {
  const response = await fetch(`${API}/api${path}`, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
function toast(message, error = false) {
  const el = $("toast"); el.textContent = message; el.classList.remove("hidden", "error");
  if (error) el.classList.add("error");
  window.clearTimeout(toast.timer); toast.timer = window.setTimeout(() => el.classList.add("hidden"), 4500);
}
function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function initials(email = "?") { return email.slice(0, 1).toUpperCase(); }

async function boot() {
  try {
    await api("/me");
    $("loginView").classList.add("hidden"); $("appView").classList.remove("hidden");
    await loadAccounts();
  } catch {
    $("appView").classList.add("hidden"); $("loginView").classList.remove("hidden");
  }
}
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("loginError").textContent = "";
  try {
    await api("/login", { method: "POST", body: JSON.stringify({ password: $("appPassword").value }) });
    $("appPassword").value = ""; await boot();
  } catch (err) { $("loginError").textContent = err.message; }
});
$("logoutBtn").addEventListener("click", async () => { try { await api("/logout", { method: "POST", body: "{}" }); } finally { location.reload(); } });

async function loadAccounts() {
  const result = await api("/accounts"); accounts = result.accounts || [];
  renderAccounts(); renderSecuritySelect(); renderAccountTable(); renderComposeAccounts();
  $("statAccounts").textContent = accounts.length;
  if (!accounts.length) {
    $("mailList").innerHTML = `<div class="welcome-empty"><div class="empty-icon">✉</div><h3>Your inbox, brought together.</h3><p>Connect a Google account, then load its messages here.</p><button class="primary" id="emptyAddBtn">Connect first account</button></div>`;
    $("emptyAddBtn").onclick = addGoogleAccount;
  }
}
function renderAccounts() {
  $("accountList").innerHTML = accounts.length ? accounts.map(a => `<button class="account-item ${activeAccountId===a.id?"selected":""}" data-account="${escapeHtml(a.id)}"><span class="account-avatar">${escapeHtml(initials(a.email))}</span><span>${escapeHtml(a.email)}</span></button>`).join("") : `<div class="empty-side">No accounts connected yet.</div>`;
  document.querySelectorAll("[data-account]").forEach(btn => btn.addEventListener("click", () => { activeAccountId = btn.dataset.account; renderAccounts(); loadInbox(); }));
}
function renderSecuritySelect() {
  $("securityAccount").innerHTML = accounts.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.email)}</option>`).join("");
  renderSecurityLinks();
}
function renderSecurityLinks() {
  const account = accounts.find(a => a.id === $("securityAccount").value) || accounts[0];
  if (!account) { $("securityLinks").innerHTML = `<p class="muted">Connect a Google account first.</p>`; return; }
  const email = encodeURIComponent(account.email);
  const links = [
    ["⌑","Google Account security","Overview of security settings",`https://myaccount.google.com/security?authuser=${email}`],
    ["⚿","Password","Change your Google Account password",`https://myaccount.google.com/signinoptions/password?authuser=${email}`],
    ["◇","2-Step Verification","Manage two-step verification and Authenticator",`https://myaccount.google.com/signinoptions/two-step-verification?authuser=${email}`],
    ["✉","Recovery email","Manage recovery email",`https://myaccount.google.com/signinoptions/rescueemail?authuser=${email}`],
    ["☎","Recovery phone","Manage recovery phone",`https://myaccount.google.com/signinoptions/rescuephone?authuser=${email}`],
    ["▣","Your devices","Review devices signed in to Google",`https://myaccount.google.com/device-activity?authuser=${email}`],
    ["⚿","Passkeys and security keys","Manage passkeys and security keys",`https://myaccount.google.com/signinoptions/passkeys?authuser=${email}`]
  ];
  $("securityLinks").innerHTML = links.map(x => `<a class="security-link" href="${x[3]}" target="_blank" rel="noopener noreferrer"><span class="security-icon">${x[0]}</span><span><strong>${x[1]}</strong><small>${x[2]}</small></span><em>Manage ↗</em></a>`).join("");
}
$("securityAccount").addEventListener("change", renderSecurityLinks);
function renderAccountTable() {
  $("accountTable").innerHTML = accounts.length ? accounts.map(a => `<tr><td><div class="table-account"><span class="account-avatar">${escapeHtml(initials(a.email))}</span>${escapeHtml(a.email)}</div></td><td>${new Date(a.created_at*1000).toLocaleDateString()}</td><td><span class="muted">Google-connected account</span></td><td><button class="text-button" data-remove="${escapeHtml(a.id)}">Disconnect</button></td></tr>`).join("") : `<tr><td colspan="4" class="empty-table">No connected accounts yet.</td></tr>`;
  document.querySelectorAll("[data-remove]").forEach(btn => btn.addEventListener("click", async () => {
    if (!confirm("Disconnect this Google account from MultiGmail? This does not delete the Google account.")) return;
    try { await api(`/accounts/${encodeURIComponent(btn.dataset.remove)}`, { method: "DELETE" }); await loadAccounts(); toast("Account disconnected."); }
    catch (e) { toast(e.message, true); }
  }));
}
function renderComposeAccounts() {
  $("composeAccount").innerHTML = accounts.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.email)}</option>`).join("");
}
async function addGoogleAccount() {
  if (!accounts.length) { /* first account uses same OAuth flow */ }
  try {
    const result = await api("/auth/google/url");
    location.href = result.url;
  } catch (e) { toast(e.message, true); }
}
$("addAccountBtn").addEventListener("click", addGoogleAccount);
$("addAccountMini").addEventListener("click", addGoogleAccount);
$("emptyAddBtn")?.addEventListener("click", addGoogleAccount);

async function loadInbox() {
  if (!accounts.length) { toast("Connect a Google account first.", true); return; }
  $("mailList").innerHTML = `<div class="welcome-empty"><p>Loading messages…</p></div>`;
  try {
    const selected = activeAccountId === "all" ? accounts : accounts.filter(a => a.id === activeAccountId);
    const batches = await Promise.all(selected.map(async a => {
      const result = await api(`/messages?accountId=${encodeURIComponent(a.id)}&maxResults=20`);
      return (result.messages || []).map(m => ({ ...m, accountEmail: a.email, accountId: a.id }));
    }));
    cachedMessages = batches.flat().sort((a,b) => (b.internalDate||0)-(a.internalDate||0));
    $("statMessages").textContent = cachedMessages.length;
    renderMessages(cachedMessages);
  } catch (e) { $("mailList").innerHTML = `<div class="welcome-empty"><h3>Could not load mail</h3><p>${escapeHtml(e.message)}</p></div>`; }
}
function renderMessages(messages) {
  if (!messages.length) { $("mailList").innerHTML = `<div class="welcome-empty"><div class="empty-icon">✓</div><h3>No messages found</h3><p>Try another account or refresh your inbox.</p></div>`; return; }
  $("mailList").innerHTML = messages.map(m => `<div class="mail-row" data-message="${escapeHtml(m.id)}" data-account-id="${escapeHtml(m.accountId)}"><input class="mail-check" type="checkbox" aria-label="Select message"><span class="mail-from">${escapeHtml(m.from || m.accountEmail)}</span><span class="mail-summary"><strong>${escapeHtml(m.subject || "(no subject)")}</strong> — ${escapeHtml(m.snippet || "")}</span><span class="mail-date">${m.internalDate ? new Date(Number(m.internalDate)).toLocaleDateString() : ""}</span></div>`).join("");
  document.querySelectorAll("[data-message]").forEach(row => row.addEventListener("click", (e) => { if (e.target.type === "checkbox") return; openMessage(row.dataset.accountId, row.dataset.message); }));
}
async function openMessage(accountId, messageId) {
  try {
    const result = await api(`/messages/${encodeURIComponent(messageId)}?accountId=${encodeURIComponent(accountId)}`);
    currentMessage = { ...result.message, accountId };
    $("messageSubject").textContent = currentMessage.subject || "(no subject)";
    $("messageMeta").textContent = `${currentMessage.from || "Unknown sender"}  ·  ${currentMessage.date || ""}  ·  ${currentMessage.accountEmail || ""}`;
    $("messageBody").textContent = currentMessage.body || currentMessage.snippet || "(No plain-text body available.)";
    showPanel("message"); $("pageTitle").textContent = "Message";
  } catch (e) { toast(e.message, true); }
}
function showPanel(name) {
  ["inbox","security","database","automation","message"].forEach(p => $(`${p}Panel`).classList.toggle("hidden", p !== name));
}
function setView(view) {
  currentView = view;
  document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === view));
  const titles = { inbox:["Inbox","A calmer place to manage all your mail."], sent:["Sent","Messages sent from your connected accounts."], starred:["Starred","Important messages you have starred."], drafts:["Drafts","Your saved message drafts."], security:["Security center","Manage Google security settings for each account."], database:["Account database","Your connected Google account directory."], automation:["Automation","Tools and schedules for your workspace."] };
  $("pageTitle").textContent = titles[view][0]; $("pageSubtitle").textContent = titles[view][1];
  $("pageEyebrow").textContent = view === "security" ? "ACCOUNT PROTECTION" : view === "database" ? "CONNECTED IDENTITIES" : "YOUR WORKSPACE";
  if (view === "security") showPanel("security");
  else if (view === "database") showPanel("database");
  else if (view === "automation") showPanel("automation");
  else { showPanel("inbox"); if (view === "inbox") loadInbox(); else toast("This mailbox view is planned for the next build. Inbox is available now."); }
}
document.querySelectorAll(".nav-item[data-view]").forEach(b => b.addEventListener("click", () => { setView(b.dataset.view); $("sidebar").classList.remove("open"); }));
$("loadMailBtn").addEventListener("click", loadInbox); $("mailRefresh").addEventListener("click", loadInbox); $("refreshBtn").addEventListener("click", () => { loadAccounts().then(loadInbox).catch(e => toast(e.message,true)); });
$("composeBtn").addEventListener("click", () => { if (!accounts.length) return toast("Connect a Google account first.", true); $("composeDialog").showModal(); });
$("closeCompose").addEventListener("click", () => $("composeDialog").close());
$("composeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/messages/send", { method: "POST", body: JSON.stringify({ accountId: $("composeAccount").value, to: $("composeTo").value, subject: $("composeSubject").value, body: $("composeBody").value }) });
    $("composeDialog").close(); $("composeTo").value = ""; $("composeSubject").value = ""; $("composeBody").value = ""; toast("Message sent through Gmail."); 
  } catch (err) { toast(err.message, true); }
});
$("backToInbox").addEventListener("click", () => { showPanel("inbox"); setView("inbox"); });
$("replyBtn").addEventListener("click", () => {
  if (!currentMessage) return;
  $("composeAccount").value = currentMessage.accountId;
  const from = currentMessage.from || ""; const match = from.match(/<([^>]+)>/);
  $("composeTo").value = match ? match[1] : from;
  $("composeSubject").value = (currentMessage.subject || "").startsWith("Re:") ? currentMessage.subject : `Re: ${currentMessage.subject || ""}`;
  $("composeBody").value = `\n\n--- Original message ---\n${currentMessage.body || ""}`;
  $("composeDialog").showModal();
});
$("searchInput").addEventListener("keydown", e => { if (e.key === "Enter") { const q = e.target.value.trim().toLowerCase(); renderMessages(cachedMessages.filter(m => `${m.from} ${m.subject} ${m.snippet} ${m.accountEmail}`.toLowerCase().includes(q))); } });
$("openSidebar").addEventListener("click", () => $("sidebar").classList.add("open"));
$("closeSidebar").addEventListener("click", () => $("sidebar").classList.remove("open"));
$("selectAll").addEventListener("click", () => document.querySelectorAll(".mail-check").forEach(c => c.checked = !c.checked));

const params = new URLSearchParams(location.search);
if (params.has("connected")) { history.replaceState({}, "", "/"); toast(`Connected ${params.get("connected")} successfully.`); }
if (params.has("oauth_error")) { history.replaceState({}, "", "/"); setTimeout(() => toast(params.get("oauth_error"), true), 300); }
boot();

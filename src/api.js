const COOKIE = "mg_session";
const SESSION_SECONDS = 60 * 60 * 24 * 14;
const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GMAIL = "https://gmail.googleapis.com/gmail/v1";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
}
function randomId(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function getCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  const found = raw.split(";").map(x => x.trim()).find(x => x.startsWith(`${name}=`));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : null;
}
function cookie(value, maxAge) {
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
async function session(request, env) {
  const token = getCookie(request, COOKIE);
  if (!token) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(hash, Math.floor(Date.now()/1000)).first();
  return row || null;
}
function keyBytes(env) {
  if (!env.TOKEN_ENCRYPTION_KEY) throw new Error("TOKEN_ENCRYPTION_KEY is not configured.");
  const raw = atob(env.TOKEN_ENCRYPTION_KEY);
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (bytes.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be base64 for exactly 32 random bytes.");
  return bytes;
}
async function encrypt(value, env) {
  if (!value) return null;
  const key = await crypto.subtle.importKey("raw", keyBytes(env), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  const joined = new Uint8Array(iv.length + ciphertext.byteLength); joined.set(iv); joined.set(new Uint8Array(ciphertext), iv.length);
  return btoa(String.fromCharCode(...joined));
}
async function decrypt(value, env) {
  if (!value) return null;
  const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
  const iv = bytes.slice(0, 12), ciphertext = bytes.slice(12);
  const key = await crypto.subtle.importKey("raw", keyBytes(env), "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(plain);
}
async function requireSession(request, env) {
  const s = await session(request, env);
  if (!s) throw new Response(JSON.stringify({ error: "Please sign in to your private workspace." }), { status: 401, headers: { "content-type": "application/json" } });
  return s;
}
async function bodyJson(request) { try { return await request.json(); } catch { return {}; } }
function redirect(url) { return Response.redirect(url, 302); }
function b64url(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = ""; bytes.forEach(b => binary += String.fromCharCode(b));
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function decodeB64url(value = "") {
  const normalized = value.replace(/-/g,"+").replace(/_/g,"/");
  const padded = normalized + "=".repeat((4-normalized.length%4)%4);
  return new TextDecoder().decode(Uint8Array.from(atob(padded), c => c.charCodeAt(0)));
}
function header(headers, name) { return (headers || []).find(h => h.name?.toLowerCase() === name.toLowerCase())?.value || ""; }
function extractText(payload) {
  if (!payload) return "";
  if (payload.mimeType === "text/plain" && payload.body?.data) return decodeB64url(payload.body.data);
  for (const part of (payload.parts || [])) {
    const found = extractText(part); if (found) return found;
  }
  if (payload.mimeType === "text/html" && payload.body?.data) {
    return decodeB64url(payload.body.data).replace(/<style[\s\S]*?<\/style>/gi," ").replace(/<script[\s\S]*?<\/script>/gi," ").replace(/<[^>]+>/g," ").replace(/&nbsp;/g," ").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">");
  }
  return "";
}
async function googleToken(account, env) {
  let access = await decrypt(account.access_token_enc, env);
  if (access && account.token_expires_at > Date.now() + 60_000) return access;
  const refresh = await decrypt(account.refresh_token_enc, env);
  if (!refresh) throw new Error(`Reconnect ${account.email}; no refresh token is stored.`);
  const response = await fetch(GOOGLE_TOKEN, { method:"POST", headers:{"content-type":"application/x-www-form-urlencoded"}, body:new URLSearchParams({ client_id:env.GOOGLE_CLIENT_ID, client_secret:env.GOOGLE_CLIENT_SECRET, refresh_token:refresh, grant_type:"refresh_token" }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error_description || data.error || "Google token refresh failed.");
  access = data.access_token;
  await env.DB.prepare("UPDATE accounts SET access_token_enc=?, token_expires_at=?, updated_at=? WHERE id=?")
    .bind(await encrypt(access,env), Date.now() + (data.expires_in || 3600)*1000, Math.floor(Date.now()/1000), account.id).run();
  return access;
}
async function getAccount(env, id) {
  return env.DB.prepare("SELECT * FROM accounts WHERE id=?").bind(id).first();
}
async function gmailFetch(account, env, path, options = {}) {
  const token = await googleToken(account, env);
  const response = await fetch(`${GMAIL}/users/me/${path}`, { ...options, headers: { Authorization:`Bearer ${token}`, ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `Gmail API error (${response.status})`);
  return data;
}
function appUrl(request) { return new URL(request.url).origin; }

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, "");
  const method = request.method;

  try {
    if (method === "GET" && path === "health") {
      await env.DB.prepare("SELECT 1").first();
      return json({ ok: true, database: "connected" });
    }
    if (method === "POST" && path === "login") {
      const { password } = await bodyJson(request);
      if (!env.APP_PASSWORD || typeof password !== "string" || password.length < 1) return json({error:"App password is not configured."},500);
      if (password !== env.APP_PASSWORD) return json({error:"Incorrect administrator password."},401);
      const raw = randomId(32), id = crypto.randomUUID(), now = Math.floor(Date.now()/1000);
      await env.DB.prepare("INSERT INTO sessions (id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(id, await sha256(raw), now+SESSION_SECONDS, now).run();
      return json({ok:true},200,{ "set-cookie":cookie(raw,SESSION_SECONDS) });
    }
    if (method === "POST" && path === "logout") {
      const token = getCookie(request, COOKIE);
      if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(token)).run();
      return json({ok:true},200,{ "set-cookie":cookie("",0) });
    }
    if (method === "GET" && path === "me") {
      await requireSession(request,env); return json({ok:true});
    }
    if (method === "GET" && path === "auth/google/url") {
      const s = await requireSession(request,env);
      if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_REDIRECT_URI) return json({error:"Google OAuth is not configured yet. Follow the deployment guide."},500);
      const state = randomId(24);
      await env.DB.prepare("INSERT INTO oauth_states (state_hash, session_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(state), s.id, Math.floor(Date.now()/1000)+600).run();
      const params = new URLSearchParams({
        client_id:env.GOOGLE_CLIENT_ID, redirect_uri:env.GOOGLE_REDIRECT_URI, response_type:"code",
        scope:"openid email profile https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send",
        access_type:"offline", prompt:"consent select_account", state
      });
      return json({url:`${GOOGLE_AUTH}?${params.toString()}`});
    }
    if (method === "GET" && path === "auth/google/callback") {
      const state = url.searchParams.get("state"), code = url.searchParams.get("code");
      if (!state || !code) return redirect(`${appUrl(request)}/?oauth_error=Google+authorization+was+cancelled`);
      const stateHash = await sha256(state), now = Math.floor(Date.now()/1000);
      const saved = await env.DB.prepare("SELECT session_id FROM oauth_states WHERE state_hash=? AND expires_at>?").bind(stateHash,now).first();
      await env.DB.prepare("DELETE FROM oauth_states WHERE state_hash=?").bind(stateHash).run();
      const current = await session(request,env);
      if (!saved || !current || current.id !== saved.session_id) return redirect(`${appUrl(request)}/?oauth_error=Session+expired.+Please+sign+in+again`);
      const tokenResponse = await fetch(GOOGLE_TOKEN,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({code,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:env.GOOGLE_REDIRECT_URI,grant_type:"authorization_code"})});
      const tokens = await tokenResponse.json();
      if (!tokenResponse.ok) return redirect(`${appUrl(request)}/?oauth_error=${encodeURIComponent(tokens.error_description || tokens.error || "Google+OAuth+failed")}`);
      const userResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo",{headers:{Authorization:`Bearer ${tokens.access_token}`}});
      const user = await userResponse.json();
      if (!userResponse.ok || !user.email) return redirect(`${appUrl(request)}/?oauth_error=Could+not+read+Google+account+profile`);
      const existing = await env.DB.prepare("SELECT id, refresh_token_enc FROM accounts WHERE email=?").bind(user.email).first();
      const id = existing?.id || crypto.randomUUID();
      const refreshEnc = tokens.refresh_token ? await encrypt(tokens.refresh_token,env) : existing?.refresh_token_enc || null;
      await env.DB.prepare(`INSERT INTO accounts (id,email,display_name,picture,access_token_enc,refresh_token_enc,token_expires_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(email) DO UPDATE SET display_name=excluded.display_name,picture=excluded.picture,access_token_enc=excluded.access_token_enc,refresh_token_enc=COALESCE(excluded.refresh_token_enc,accounts.refresh_token_enc),token_expires_at=excluded.token_expires_at,updated_at=excluded.updated_at`)
        .bind(id,user.email,user.name||"",user.picture||"",await encrypt(tokens.access_token,env),refreshEnc,Date.now()+(tokens.expires_in||3600)*1000,now,now).run();
      return redirect(`${appUrl(request)}/?connected=${encodeURIComponent(user.email)}`);
    }

    await requireSession(request,env);

    if (method === "GET" && path === "accounts") {
      const { results } = await env.DB.prepare("SELECT id,email,display_name,picture,created_at FROM accounts ORDER BY created_at DESC").all();
      return json({accounts:results});
    }
    if (method === "DELETE" && path.startsWith("accounts/")) {
      const id = decodeURIComponent(path.slice("accounts/".length));
      await env.DB.prepare("DELETE FROM accounts WHERE id=?").bind(id).run();
      return json({ok:true});
    }
    if (method === "GET" && path === "messages") {
      const account = await getAccount(env,url.searchParams.get("accountId"));
      if (!account) return json({error:"Account not found."},404);
      const max = Math.min(Math.max(Number(url.searchParams.get("maxResults")||20),1),50);
      const q = url.searchParams.get("q") || "in:inbox";
      const list = await gmailFetch(account,env,`messages?maxResults=${max}&q=${encodeURIComponent(q)}`);
      const messages = await Promise.all((list.messages||[]).map(async m => {
        const detail = await gmailFetch(account,env,`messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
        return {id:m.id,threadId:m.threadId,snippet:detail.snippet||"",from:header(detail.payload?.headers,"From"),subject:header(detail.payload?.headers,"Subject"),internalDate:detail.internalDate};
      }));
      return json({messages});
    }
    if (method === "GET" && path.startsWith("messages/")) {
      const id = decodeURIComponent(path.slice("messages/".length));
      const account = await getAccount(env,url.searchParams.get("accountId"));
      if (!account) return json({error:"Account not found."},404);
      const detail = await gmailFetch(account,env,`messages/${encodeURIComponent(id)}?format=full`);
      return json({message:{id:detail.id,threadId:detail.threadId,snippet:detail.snippet,from:header(detail.payload?.headers,"From"),to:header(detail.payload?.headers,"To"),subject:header(detail.payload?.headers,"Subject"),date:header(detail.payload?.headers,"Date"),body:extractText(detail.payload),accountEmail:account.email}});
    }
    if (method === "POST" && path === "messages/send") {
      const {accountId,to,subject,body} = await bodyJson(request);
      if (!accountId || !to || !body) return json({error:"Choose an account and enter a recipient and message."},400);
      const account = await getAccount(env,accountId);
      if (!account) return json({error:"Account not found."},404);
      const safeSubject = String(subject||"").replace(/[\r\n]/g," ");
      const raw = [`To: ${to}`,`Subject: ${safeSubject}`,"MIME-Version: 1.0","Content-Type: text/plain; charset=UTF-8","",String(body)].join("\r\n");
      await gmailFetch(account,env,"messages/send",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({raw:b64url(raw)})});
      return json({ok:true});
    }
    return json({error:"API route not found."},404);
  } catch (error) {
    if (error instanceof Response) return error;
    console.error("MultiGmail API error:",error);
    return json({error:error.message || "Unexpected server error."},500);
  }
}

// Firestore over REST, authenticated as the service account. No SDK: the
// Workers runtime has WebCrypto and fetch, which is all this needs.

const enc = new TextEncoder();
const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function pemToDer(pem) {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0)).buffer;
}

let cached = null; // { token, exp }

export async function accessToken(key, now = Date.now()) {
  if (cached && cached.exp - 60_000 > now) return cached.token;
  const iat = Math.floor(now / 1000);
  const header = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = b64url(
    enc.encode(
      JSON.stringify({
        iss: key.client_email,
        scope: "https://www.googleapis.com/auth/datastore",
        aud: "https://oauth2.googleapis.com/token",
        iat,
        exp: iat + 3600,
      })
    )
  );
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(key.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, enc.encode(`${header}.${claims}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${b64url(sig)}`,
    }),
  });
  if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
  const { access_token, expires_in } = await res.json();
  cached = { token: access_token, exp: now + expires_in * 1000 };
  return access_token;
}

export function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toValue(x)])) } };
}

export function fromValue(v) {
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromValue);
  if ("mapValue" in v) return fromFields(v.mapValue.fields || {});
  return null;
}

export const fromFields = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, fromValue(v)]));

const base = (key) => `https://firestore.googleapis.com/v1/projects/${key.project_id}/databases/(default)/documents`;

export async function readDoc(key, uid) {
  const token = await accessToken(key);
  const res = await fetch(`${base(key)}/users/${encodeURIComponent(uid)}`, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 404) return { data: {}, updateTime: null };
  if (!res.ok) throw new Error(`read failed: ${res.status}`);
  const doc = await res.json();
  return { data: fromFields(doc.fields || {}), updateTime: doc.updateTime };
}

// Writes only the named fields, and only if the document has not changed
// since it was read (so the app or higglehaven1 writing at the same moment
// makes this fail and retry instead of overwriting them).
export async function writeFields(key, uid, fields, updateTime) {
  const token = await accessToken(key);
  const name = `projects/${key.project_id}/databases/(default)/documents/users/${encodeURIComponent(uid)}`;
  const write = {
    update: { name, fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toValue(v)])) },
    updateMask: { fieldPaths: Object.keys(fields) },
    currentDocument: updateTime ? { updateTime } : { exists: false },
  };
  const res = await fetch(`${base(key)}:commit`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ writes: [write] }),
  });
  if (res.ok) return { ok: true };
  if (res.status === 409 || res.status === 400) {
    const body = await res.json().catch(() => ({}));
    const status = body?.error?.status;
    if (status === "ABORTED" || status === "FAILED_PRECONDITION") return { ok: false, conflict: true };
  }
  throw new Error(`write failed: ${res.status}`);
}

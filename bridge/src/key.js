// Reads the service-account key out of whatever the secret field actually
// holds. Pasting a key into a phone's text box can change it: wrapped in
// quotes, real line breaks where the file had "\n", stray spaces. So this
// accepts valid JSON, JSON that was quoted once more, and (failing both) pulls
// the three fields out of the text directly.

export function parseKey(raw) {
  if (typeof raw !== "string") return { error: "not set", info: { present: false } };
  let text = raw.replace(/^﻿/, "").trim();
  const info = {
    present: true,
    length: raw.length,
    first: text.slice(0, 1),
    last: text.slice(-1),
  };

  let obj = null;
  try {
    obj = JSON.parse(text);
    if (typeof obj === "string") obj = JSON.parse(obj); // was quoted twice
  } catch {
    obj = null;
  }

  if (!obj || typeof obj !== "object") {
    const pick = (name) => (text.match(new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`)) || [])[1];
    const pem = (text.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/) || [])[0];
    obj = { client_email: pick("client_email"), project_id: pick("project_id"), private_key: pem };
  }

  const found = {
    client_email: !!obj.client_email,
    project_id: !!obj.project_id,
    private_key: !!obj.private_key && /BEGIN PRIVATE KEY/.test(obj.private_key) && /END PRIVATE KEY/.test(obj.private_key),
  };
  info.found = found;
  if (!found.client_email || !found.project_id || !found.private_key) return { error: "incomplete", info };
  return { key: { client_email: obj.client_email, project_id: obj.project_id, private_key: obj.private_key }, info };
}

import { readDoc, writeFields } from "./firestore.js";
import { applyOps, OpError } from "./ops.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

async function sameSecret(a, b) {
  const h = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

export default {
  async fetch(request, env) {
    const auth = request.headers.get("authorization") || "";
    if (!env.BRIDGE_TOKEN || !(await sameSecret(auth, `Bearer ${env.BRIDGE_TOKEN}`))) {
      return json({ error: "unauthorized" }, 401);
    }
    const url = new URL(request.url);

    try {
      let key;
      try {
        key = JSON.parse(env.SERVICE_ACCOUNT_JSON);
        if (!key.client_email || !key.private_key || !key.project_id) throw new Error("incomplete");
      } catch {
        return json({ error: "SERVICE_ACCOUNT_JSON is missing or is not the complete key file (it must be valid JSON containing client_email, private_key and project_id)" }, 500);
      }
      const uid = env.TODO_UID;
      if (!uid) return json({ error: "TODO_UID is not set" }, 500);
      if (request.method === "GET" && url.pathname === "/list") {
        const since = Number(url.searchParams.get("since")) || 0;
        const { data } = await readDoc(key, uid);
        return json({
          rev: data.rev ?? 0,
          changeSeq: data.changeSeq ?? 0,
          tasks: data.tasks ?? [],
          calendar: data.calendar ?? [],
          completedCount: (data.completed ?? []).length,
          changes: (data.changes ?? []).filter((c) => c.seq > since),
        });
      }
      if (request.method === "POST" && url.pathname === "/ops") {
        const { ops } = await request.json();
        for (let attempt = 0; attempt < 4; attempt++) {
          const { data, updateTime } = await readDoc(key, uid);
          const { fields, results } = applyOps(data, ops);
          const w = await writeFields(key, uid, fields, updateTime);
          if (w.ok) return json({ ok: true, results, changeSeq: fields.changeSeq });
        }
        return json({ error: "the list kept changing; try again" }, 409);
      }
      return json({ error: "not found" }, 404);
    } catch (err) {
      if (err instanceof OpError) return json({ error: err.message }, 400);
      return json({ error: `bridge error: ${String(err.message || err).slice(0, 200)}` }, 502);
    }
  },
};

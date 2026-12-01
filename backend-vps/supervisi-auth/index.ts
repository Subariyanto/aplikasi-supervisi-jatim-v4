// =====================================================================
// EduSmartDigital — Auth Edge Function untuk aplikasi Supervisi PM KBC v4
//
// TERISOLASI dari `edusmart-auth` (dipakai e-RHK, PKG, PKKM, PKPM).
// Semua query di sini hanya menyentuh app_id = 'supervisi' lewat RPC fn_sv_*.
//
// YANG DISIMPAN DI SERVER: akun, kode aktivasi, status aktif.
// YANG TIDAK PERNAH DISIMPAN: data supervisi, madrasah, guru, penilaian.
// Tidak ada endpoint di file ini untuk mengunggah data aplikasi.
//
// Endpoint (semua POST, JSON):
//   /activate            {code, username, password, fullname, madrasah, device}
//   /login               {username, password, device}
//   /session             (Authorization: Bearer) -> profil akun terbaru
//   /refresh             (Authorization: Bearer) -> token baru
//   /account-list        (Bearer admin)
//   /account-save        (Bearer admin) {user_id, fullname, role, madrasah}
//   /account-reset       (Bearer admin) {user_id, new_password}
//   /account-active      (Bearer admin) {user_id, active}
//   /account-delete      (Bearer admin) {user_id}
//   /code-list           (Bearer admin)
//   /code-issue          (Bearer admin) {codes[], role, note, expires_at}
//   /code-revoke         (Bearer admin) {codes[]}
//   /code-delete         (Bearer admin) {codes[]}
//
// Keamanan:
//   - SERVICE_ROLE_KEY hanya ada di server, tidak pernah ke browser.
//   - Identitas admin diambil dari JWT yang sudah diverifikasi, BUKAN dari body.
//   - Semua RPC memeriksa ulang role di database (fn_sv_is_admin).
//   - Token berlaku 7 hari; akun dinonaktifkan langsung ditolak saat refresh.
// =====================================================================

import { create, verify, getNumericDate } from "https://deno.land/x/djwt@v3.0.2/mod.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const JWT_SECRET = Deno.env.get("JWT_SECRET")!;

const APP_ID = "supervisi";
const TOKEN_TTL_DAYS = 7;

// Origin yang boleh memanggil endpoint ini.
const ALLOWED_ORIGINS = [
  "https://subariyanto.github.io",
  "https://supervisi.pokjawasjember.com",
  "http://supervisi.pokjawasjember.com",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function json(body: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

async function signingKey(): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(JWT_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function mintToken(appId: string, userId: string): Promise<string> {
  return await create(
    { alg: "HS256", typ: "JWT" },
    {
      role: "authenticated",
      iss: "supabase",
      sub: userId,
      app_id: appId,
      user_id: userId,
      iat: getNumericDate(0),
      exp: getNumericDate(60 * 60 * 24 * TOKEN_TTL_DAYS),
    },
    await signingKey(),
  );
}

async function rpc(fn: string, args: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": SERVICE_KEY,
      "Authorization": `Bearer ${SERVICE_KEY}`,
      "Accept-Profile": "edusmart",
      "Content-Profile": "edusmart",
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    // Jangan bocorkan detail internal ke browser.
    console.error(`rpc ${fn} gagal ${res.status}: ${await res.text()}`);
    return { ok: false, error: "layanan sedang bermasalah, coba lagi" };
  }
  return await res.json();
}

// Rate limit sederhana berbasis Postgres (tabel dipakai bersama, prefix kunci).
async function allow(key: string, max: number, windowSec: number): Promise<boolean> {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/fn_pkg_rate_limit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SERVICE_KEY,
        "Authorization": `Bearer ${SERVICE_KEY}`,
        "Accept-Profile": "edusmart",
        "Content-Profile": "edusmart",
      },
      body: JSON.stringify({ p_key: key, p_max: max, p_window: windowSec }),
    });
    if (!res.ok) return true; // jangan blokir semua kalau rate limiter error
    return (await res.json()) === true;
  } catch {
    return true;
  }
}

// Verifikasi JWT, kembalikan klaim bila valid untuk aplikasi ini.
async function claimsFromRequest(req: Request): Promise<Record<string, unknown> | null> {
  const auth = req.headers.get("authorization") || "";
  const raw = auth.replace(/^Bearer\s+/i, "").trim();
  if (!raw) return null;
  try {
    const claims = await verify(raw, await signingKey()) as Record<string, unknown>;
    if (String(claims.app_id || "") !== APP_ID) return null;
    if (!claims.user_id && !claims.sub) return null;
    return claims;
  } catch {
    return null;
  }
}

function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (req.method !== "POST") return json({ ok: false, error: "gunakan POST" }, 405, origin);

  const path = new URL(req.url).pathname.split("/").filter(Boolean).pop() || "";
  const ip = clientIp(req);

  // ---- endpoint tanpa login ----
  if (path === "activate" || path === "login") {
    const limited = await allow(`sv:${path}:${ip}`, 15, 300);
    if (!limited) return json({ ok: false, error: "terlalu banyak percobaan, tunggu beberapa menit" }, 429, origin);
  }

  let body: Record<string, unknown> = {};
  const text = await req.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      return json({ ok: false, error: "body harus JSON" }, 400, origin);
    }
  }

  const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));

  // =================================================================
  // AKTIVASI — 1 kode = 1 akun
  // =================================================================
  if (path === "activate") {
    const code = str(body.code).trim();
    const username = str(body.username).trim();
    const password = str(body.password);
    if (!code || !username || !password) {
      return json({ ok: false, error: "kode aktivasi, username, dan password wajib diisi" }, 400, origin);
    }

    const r = await rpc("fn_sv_activate", {
      p_code: code,
      p_username: username,
      p_password: password,
      p_fullname: str(body.fullname) || null,
      p_madrasah: str(body.madrasah) || null,
      p_device: str(body.device) || null,
      p_useragent: str(req.headers.get("user-agent")).slice(0, 300) || null,
    });

    if (!r?.ok) return json({ ok: false, error: r?.error || "aktivasi gagal" }, 400, origin);
    return json({ ...r, token: await mintToken(APP_ID, str(r.user_id)), expires_in_days: TOKEN_TTL_DAYS }, 200, origin);
  }

  // =================================================================
  // LOGIN — akun sama dari perangkat mana pun
  // =================================================================
  if (path === "login") {
    const username = str(body.username).trim();
    const password = str(body.password);
    if (!username || !password) {
      return json({ ok: false, error: "username dan password wajib diisi" }, 400, origin);
    }

    const r = await rpc("fn_sv_login", {
      p_username: username,
      p_password: password,
      p_device: str(body.device) || null,
      p_useragent: str(req.headers.get("user-agent")).slice(0, 300) || null,
    });

    if (!r?.ok) return json({ ok: false, error: r?.error || "login gagal" }, 401, origin);
    return json({ ...r, token: await mintToken(APP_ID, str(r.user_id)), expires_in_days: TOKEN_TTL_DAYS }, 200, origin);
  }

  // ---- semua endpoint di bawah ini butuh token ----
  const claims = await claimsFromRequest(req);
  if (!claims) {
    return json({ ok: false, error: "sesi tidak valid, silakan login ulang" }, 401, origin);
  }
  const uid = str(claims.user_id || claims.sub);

  // =================================================================
  // SESI — dipakai aplikasi untuk memastikan akun masih aktif
  // =================================================================
  if (path === "session" || path === "refresh") {
    const r = await rpc("fn_sv_session", { p_uid: uid });
    if (!r?.ok) {
      return json({ ok: false, error: r?.error || "akun tidak aktif" }, 401, origin);
    }
    return json({ ...r, token: await mintToken(APP_ID, uid), expires_in_days: TOKEN_TTL_DAYS }, 200, origin);
  }

  // =================================================================
  // UBAH PASSWORD SENDIRI — wajib tahu password lama
  // =================================================================
  if (path === "change-password") {
    const limited = await allow(`sv:chpw:${uid}`, 10, 600);
    if (!limited) return json({ ok: false, error: "terlalu banyak percobaan, tunggu beberapa menit" }, 429, origin);
    const r = await rpc("fn_sv_change_password", {
      p_uid: uid,
      p_old: str(body.old_password),
      p_new: str(body.new_password),
    });
    return json(r, r?.ok ? 200 : 400, origin);
  }

  // =================================================================
  // KELOLA AKUN & KODE — wajib admin (dicek ulang di database)
  // =================================================================
  switch (path) {
    case "account-list": {
      const r = await rpc("fn_sv_account_list", { p_admin_uid: uid });
      return json(r, r?.ok ? 200 : 403, origin);
    }
    case "account-save": {
      const r = await rpc("fn_sv_account_save", {
        p_admin_uid: uid,
        p_user_id: str(body.user_id),
        p_fullname: str(body.fullname) || null,
        p_role: str(body.role) || null,
        p_madrasah: str(body.madrasah) || null,
      });
      return json(r, r?.ok ? 200 : 403, origin);
    }
    case "account-reset": {
      const r = await rpc("fn_sv_account_reset_password", {
        p_admin_uid: uid,
        p_user_id: str(body.user_id),
        p_new_password: str(body.new_password),
      });
      return json(r, r?.ok ? 200 : 403, origin);
    }
    case "account-active": {
      const r = await rpc("fn_sv_account_set_active", {
        p_admin_uid: uid,
        p_user_id: str(body.user_id),
        p_active: body.active !== false,
      });
      return json(r, r?.ok ? 200 : 403, origin);
    }
    case "account-delete": {
      const r = await rpc("fn_sv_account_delete", { p_admin_uid: uid, p_user_id: str(body.user_id) });
      return json(r, r?.ok ? 200 : 403, origin);
    }
    case "code-list": {
      const r = await rpc("fn_sv_code_list", { p_admin_uid: uid });
      return json(r, r?.ok ? 200 : 403, origin);
    }
    case "code-issue": {
      const codes = Array.isArray(body.codes) ? (body.codes as unknown[]).map(str) : [];
      const r = await rpc("fn_sv_code_issue", {
        p_admin_uid: uid,
        p_codes: codes,
        p_role: str(body.role) || "pengawas",
        p_note: str(body.note) || null,
        p_expires: str(body.expires_at) || null,
      });
      return json(r, r?.ok ? 200 : 403, origin);
    }
    case "code-revoke": {
      const codes = Array.isArray(body.codes) ? (body.codes as unknown[]).map(str) : [];
      const r = await rpc("fn_sv_code_revoke", { p_admin_uid: uid, p_codes: codes });
      return json(r, r?.ok ? 200 : 403, origin);
    }
    case "code-delete": {
      const codes = Array.isArray(body.codes) ? (body.codes as unknown[]).map(str) : [];
      const r = await rpc("fn_sv_code_delete", { p_admin_uid: uid, p_codes: codes });
      return json(r, r?.ok ? 200 : 403, origin);
    }
  }

  return json({ ok: false, error: "rute tidak dikenal" }, 404, origin);
});
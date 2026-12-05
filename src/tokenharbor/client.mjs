/**
 * Token Harbor (tokenharbor.ai) provisioning client.
 *
 * Verified flow (Drive the real UI; Token Harbor is a Next.js app whose auth
 * runs entirely through its own session, not a documented public JSON API):
 *
 *   1. GET  /login?mode=signup          -> "Create your free account" card
 *   2. fill EMAIL + PASSWORD (>=12), click "Create account"
 *      -> POST /api/auth/signup-precheck, then a Supabase-backed session is set
 *      -> redirect to /dashboard (signed in immediately)
 *   3. dashboard shows "Verify your email to make API calls"
 *      -> click "Verify email" (mails a link to tokenharbor.ai/verify-email?token=…)
 *   4. inbox reader returns that link; navigate to it
 *      -> /dashboard?verify=success   ("Email verified — API access is on")
 *   5. sidebar "API Key" -> "+ New key" -> type a LABEL -> "Create key"
 *      -> the one-time `thk_live_…` secret is shown exactly once
 *
 * There is no Cloudflare Turnstile on Token Harbor as of this writing; the
 * `turnstileTimeout` option is kept for parity with sibling projects and is a
 * no-op when no widget is present.
 *
 * @module tokenharbor/client
 */

import { log } from "../utils/logger.mjs";

export const SITE = "https://tokenharbor.ai";
export const SIGNUP_URL = `${SITE}/login?mode=signup`;
export const DASHBOARD_URL = `${SITE}/dashboard`;
export const API_KEYS_URL = `${SITE}/dashboard/api-keys`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** SEL map: candidatos por ação (data-testid primeiro, texto como fallback). */
const SEL = {
  signupTab: [
    (page) => page.getByRole("button", { name: /^sign up$/i, exact: true }),
    (page) => page.locator('[data-testid="signup-tab"]').first(),
    (page) => page.locator('button:has-text("Sign up")').first(),
  ],
  createAccount: [
    (page) => page.getByRole("button", { name: /create account/i, exact: true }),
    (page) => page.locator('[data-testid="create-account"]').first(),
    (page) => page.locator('button[type="submit"]:has-text("Create account")').first(),
  ],
  enableFreeModels: [
    (page) => page.getByRole("button", { name: "Enable free models", exact: true }),
    (page) => page.getByRole("button", { name: /^enable free models$/i }),
    (page) => page.locator("button:has-text('Enable free models')").first(),
  ],
  verifyEmail: [
    (page) => page.getByRole("button", { name: /verify email/i, exact: true }),
    (page) => page.locator('[data-testid="verify-email"]').first(),
    (page) => page.locator('button:has-text("Verify email")').first(),
  ],
  newKey: [
    (page) => page.getByRole("button", { name: /\+\s*new key|new key/i, exact: true }),
    (page) => page.locator('[data-testid="new-key"]').first(),
    (page) => page.locator('button:has-text("New key")').first(),
  ],
  createKey: [
    (page) => page.getByRole("button", { name: /^create key$/i, exact: true }),
    (page) => page.locator('[data-testid="create-key"]').first(),
    (page) => page.locator('button[type="submit"]:has-text("Create key")').first(),
  ],
};

/**
 * clickAny(page, list, label) — tenta cada locator em ordem até clicar com sucesso.
 * Timeout total: 8s. Erro nomeado se todos falharem.
 */
export async function clickAny(page, locators, label) {
  const deadline = Date.now() + 8000;
  let lastErr = null;
  for (const getLocator of locators) {
    const loc = getLocator(page);
    try {
      if (await loc.count().catch(() => 0) === 0) continue;
      await loc.waitFor({ state: "visible", timeout: Math.max(500, deadline - Date.now()) });
      await loc.click({ timeout: Math.max(500, deadline - Date.now()) });
      return;
    } catch (e) {
      lastErr = e;
    }
    if (Date.now() >= deadline) break;
  }
  throw new Error(`clickAny:${label}:${String(lastErr?.message || lastErr).slice(0, 120)}`);
}

/** Body text helper. */
const textOf = (page) => page.evaluate(() => document.body.innerText).catch(() => "");

/**
 * Wait for a Cloudflare Turnstile token if the page renders a widget.
 * Returns immediately when there is no widget (the Token Harbor case).
 */
export async function settleTurnstile(page, timeoutMs = 150000) {
  const present = await page
    .evaluate(() => !!document.querySelector('input[name="cf-turnstile-response"]'))
    .catch(() => false);
  if (!present) return;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await page
      .evaluate(() => {
        const tok = document.querySelector('input[name="cf-turnstile-response"]');
        const body = document.body.innerText || "";
        return {
          token: tok ? (tok.value || "").length : 0,
          failed: /security check failed/i.test(body),
        };
      })
      .catch(() => null);
    if (!state) return;
    if (state.failed) throw new Error("turnstile: security check failed");
    if (state.token > 0) return;
    await sleep(1500);
  }
  throw new Error("turnstile did not issue a token before the timeout");
}

/**
 * Step 1–2: create the account and land on the dashboard.
 *
 * @param {import('playwright').Page} page
 * @param {string} email
 * @param {string} password
 * @param {{turnstileTimeout?:number}} [opts]
 */
export async function signup(page, email, password, opts = {}) {
  await page.goto(SIGNUP_URL, { waitUntil: "domcontentloaded", timeout: 60000 });

  // Dismiss the optional-cookie banner if present (keeps clicks unobstructed).
  await page
    .getByRole("button", { name: /essential only|accept analytics/i })
    .first()
    .click({ timeout: 4000 })
    .catch(() => {});

  // Clica na aba/botão "Sign up" se estiver presente
  try {
    await clickAny(page, SEL.signupTab, "signupTab");
    await sleep(1500);
  } catch (e) {
    if (!/clickAny:signupTab/.test(String(e))) throw e;
    // silencioso: tab pode não existir
  }

  const emailInput = page.locator('input[type="email"], input[placeholder*="example" i]').first();
  try {
    await emailInput.waitFor({ state: "visible", timeout: 10000 });
  } catch (err) {
    const pageText = await textOf(page);
    if (/quick human check|challenges\.cloudflare/i.test(pageText) || (await page.locator('iframe[src*="challenges.cloudflare.com"]').count() > 0)) {
      log.info("Cloudflare Turnstile detectado — tentando validação...");
      const deadline = Date.now() + 35000;
      while (Date.now() < deadline) {
        try {
          const cfIframe = page.locator('iframe[src*="challenges.cloudflare.com"]').first();
          if (await cfIframe.isVisible().catch(() => false)) {
            const bbox = await cfIframe.boundingBox().catch(() => null);
            if (bbox) {
              await page.mouse.click(bbox.x + 30, bbox.y + (bbox.height / 2)).catch(() => {});
              await sleep(2000);
            }
          }
          for (const f of page.frames()) {
            if (f.url().includes("challenges.cloudflare.com")) {
              const box = f.locator('input[type="checkbox"], #challenge-stage, .ctp-checkbox-label, div[role="checkbox"]').first();
              if (await box.isVisible({ timeout: 1000 }).catch(() => false)) {
                await box.click({ delay: 120 + Math.random() * 150 }).catch(() => {});
                await sleep(2000);
              }
            }
          }
        } catch (_) {}
        if (await emailInput.isVisible().catch(() => false)) break;
        await sleep(1500);
      }
    }
    await emailInput.waitFor({ state: "visible", timeout: 15000 });
  }
  await emailInput.fill(email);

  const passInput = page.locator('input[type="password"]').first();
  await passInput.waitFor({ state: "visible", timeout: 15000 });
  await passInput.fill(password);

  await Promise.all([
    page.waitForLoadState("domcontentloaded").catch(() => {}),
    clickAny(page, SEL.createAccount, "createAccount"),
  ]);
  await sleep(3000);

  let text = await textOf(page);

  // Token Harbor applies a soft anti-abuse throttle; back off and retry once.
  if (/doing that a bit fast|take a breath/i.test(text)) {
    log.warn("signup throttled; backing off and retrying once");
    await sleep(45000);
    // The throttle clears the fields, so refill before resubmitting.
    await emailInput.fill(email).catch(() => {});
    await passInput.fill(password).catch(() => {});
    await Promise.all([
      page.waitForLoadState("domcontentloaded").catch(() => {}),
      page.getByRole("button", { name: /create account/i }).first().click(),
    ]);
    await sleep(4000);
    text = await textOf(page);
    if (/doing that a bit fast|take a breath/i.test(text)) {
      throw new Error("rate-limit: signup throttled by Token Harbor");
    }
  }

  // Detecta rate-limit de signup por rede/IP — TH bloqueia este IP por 1 hora
  // Mensagem exata: "Too many sign-ups from this network. Please try again in an hour."
  if (/too many sign.?ups|try again in an hour|many sign-ups from this network/i.test(text)) {
    try {
      const { appendFileSync } = await import("node:fs");
      appendFileSync("logs/worker-debug.log", `[network-ratelimit] email=${email} — TH bloqueou IP por 1h. Aguardando 65min...\n`);
    } catch {}
    // Espera 65 minutos para o ban do IP expirar, depois retenta
    throw new Error("rate-limit: too many sign-ups from this network — tente em 1 hora");
  }

  // DEBUG: escreve diagnóstico no arquivo de log
  try {
    const { appendFileSync } = await import("node:fs");
    appendFileSync("logs/worker-debug.log", `[signup-debug] url=${page.url()} email=${email} text="${text.slice(0, 400).replace(/\s+/g, " ")}"\n`);
  } catch { /* não interrompe o fluxo */ }

  // Email já cadastrado — regex corrigido para não pegar "Already on board? Sign in"
  if (/already|exists|in use/i.test(text) && /sign up|create your free account/i.test(text)
      && !/already on board/i.test(text)) {
    try {
      const { appendFileSync } = await import("node:fs");
      appendFileSync("logs/worker-debug.log", `[email-taken] email=${email} text="${text.slice(0,300).replace(/\s+/g," ")}"\n`);
    } catch {}
    throw new Error("email already registered");
  }

  // Detecta domínio bloqueado / email inválido
  if (/invalid email|disposable|not allowed|blocked/i.test(text)) {
    try {
      const { appendFileSync } = await import("node:fs");
      appendFileSync("logs/worker-debug.log", `[domain-blocked] email=${email} text="${text.slice(0,300).replace(/\s+/g," ")}"\n`);
    } catch {}
    throw new Error("email already registered");
  }

  // A successful signup redirects to /dashboard.
  if (!/\/dashboard/.test(page.url())) {
    await page.waitForURL(/\/dashboard/, { timeout: 30000 }).catch(() => {});
  }
  if (!/\/dashboard/.test(page.url())) {
    throw new Error(`signup did not reach the dashboard: ${text.slice(0, 160)}`);
  }
  log.ok("account created, signed in");
}

/**
 * Login ke akun yang SUDAH ADA (recheck mode): goto /login, isi email+password,
 * submit, tunggu redirect ke /dashboard. Dipakai oleh `src/recheck.mjs`.
 *
 * @param {import('playwright').Page} page
 * @param {string} email
 * @param {string} password
 */
export async function login(page, email, password) {
  await page.goto(`${SITE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page
    .getByRole("button", { name: /essential only|accept analytics/i })
    .first()
    .click({ timeout: 4000 })
    .catch(() => {});

  const emailInput = page.locator('input[type="email"], input[placeholder*="example" i]').first();
  await emailInput.waitFor({ state: "visible", timeout: 30000 });
  await emailInput.fill(email);

  const passInput = page.locator('input[type="password"]').first();
  await passInput.waitFor({ state: "visible", timeout: 15000 });
  await passInput.fill(password);

  // Submit: button[type=submit] DULUAN — halaman login punya tab "Sign in" dan
  // tombol submit "Sign in" (getByRole().first() bisa kena tab yang bukan submit).
  let sub = page.locator('button[type="submit"]:has-text("Sign in")').first();
  if (!(await sub.count())) sub = page.locator('button[type="submit"]').first();
  await Promise.all([
    page.waitForLoadState("domcontentloaded").catch(() => {}),
    sub.click({ timeout: 10000 }),
  ]);
  await sleep(3000);

  const text = await textOf(page);
  if (/doing that a bit fast|take a breath/i.test(text)) {
    throw new Error("rate-limit: login throttled by Token Harbor");
  }
  if (/invalid|wrong|incorrect|not found/i.test(text) && /password|credential|email/i.test(text)) {
    throw new Error(`login rejected: ${text.match(/[^\n]*(?:invalid|wrong|incorrect)[^\n]*/i)?.[0]?.slice(0, 120) || "bad credentials"}`);
  }
  if (!/\/dashboard/.test(page.url())) {
    await page.waitForURL(/\/dashboard/, { timeout: 30000 }).catch(() => {});
  }
  if (!/\/dashboard/.test(page.url())) {
    throw new Error(`login did not reach the dashboard: ${text.slice(0, 160)}`);
  }
  log.ok("login OK, di dashboard");
}

/**
 * Step 2b: enable free models on the dashboard if the button is shown.
 * Turbo reference: after signup, click "Enable free models" so the account
 * gets its free model access instead of staying in the limited state.
 * Returns true ONLY when the SERVER confirms activation (fetch /api/me/free-tier
 * -> activated === true) — a DOM click alone is NOT proof ("free models are
 * turn off for your account" happens when the button click lands but the
 * server never activates the allowance).
 *
 * @param {import('playwright').Page} page
 */
export async function enableFreeModels(page) {
  // Ground truth helper: server bilang free models aktif?
  const serverActive = () =>
    page
      .evaluate(() =>
        fetch("/api/me/free-tier", { credentials: "include", signal: AbortSignal.timeout(15000) })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
      )
      .then((q) => q?.activated === true)
      .catch(() => false);

  // 0. Sudah aktif dari server? Nggak usah klik apa-apa.
  if (await serverActive()) {
    log.ok("free models sudah enabled (server: activated=true)");
    return true;
  }

  // Cuma tombol aksi "Enable free models" — JANGAN match "free models" doang
  // (card plan/badge lain ikut ke-klik dan dianggap sukses).
  try {
    await clickAny(page, SEL.enableFreeModels, "enableFreeModels");
    await sleep(1200);
    // Verificação SERVER (ground truth), não só state do botão.
    // Às vezes precisa de alguns segundos pra allowance ativar de verdade.
    for (let v = 0; v < 3; v++) {
      if (await serverActive()) {
        log.ok("free models enabled ✅ (server activated=true)");
        return true;
      }
      await sleep(1500);
    }
    log.warn("free models: botão clicado mas server ainda activated=false — não considerado enabled");
    return false;
  } catch (e) {
    log.warn(`free models: clique falhou — ${String(e.message || e).slice(0, 120)}`);
    return false;
  }
}

/**
 * Step 3: click "Verify email" on the dashboard.
 * Returns true if Token Harbor acknowledged the send.
 *
 * @param {import('playwright').Page} page
 */
export async function requestVerificationEmail(page) {
  // Fast path: langsung hit endpoint SMTP-nya via fetch (lebih cepat & ringan
  // daripada klik UI). Kalau gagal, fallback ke interaksi UI di bawah.
  const sent = await page
    .evaluate(() =>
      fetch("/api/me/send-verification-email", {
        method: "POST",
        credentials: "include",
        signal: AbortSignal.timeout(20000),
      })
        .then((r) => r.ok)
        .catch(() => false)
    )
    .catch(() => false);
  if (sent) {
    log.info("verification email requested (API)");
    return true;
  }

  // The modal ("Enable free models?") may cover the button; dismiss it.
  await page
    .getByRole("button", { name: /^not now$/i })
    .first()
    .click({ timeout: 3000 })
    .catch(() => {});

  try {
    await clickAny(page, SEL.verifyEmail, "verifyEmail");
  } catch (e) {
    if (!/clickAny:verifyEmail/.test(String(e))) throw e;
    // silencioso: verificação pode já ter sido feita
  }
  await sleep(2500);

  const text = await textOf(page);
  if (/email verified/i.test(text)) return false;
  if (/sent — check your inbox|email sent/i.test(text)) {
    log.info("verification email requested");
    return true;
  }
  // Fall through: even if the banner text is unexpected, the mail may be sent.
  log.warn("verification banner not recognised; waiting for the email anyway");
  return true;
}

/**
 * Step 4: open the verification link and confirm the account is verified.
 *
 * @param {import('playwright').Page} page
 * @param {string} link
 */
export async function openVerificationLink(page, link) {
  await Promise.all([
    page.waitForLoadState("domcontentloaded").catch(() => {}),
    page.goto(link, { waitUntil: "domcontentloaded", timeout: 60000 }),
  ]);
  await sleep(3000);
  const text = await textOf(page);
  if (/\/dashboard/.test(page.url()) && /verify=success|email verified/i.test(`${page.url()} ${text}`)) {
    log.ok("email verified");
    return true;
  }
  if (/email verified/i.test(text)) {
    log.ok("email verified");
    return true;
  }
  // Landing on the dashboard at all after the link is a strong success signal.
  if (/\/dashboard/.test(page.url())) {
    log.warn("verification page did not show an explicit success marker; continuing");
    return true;
  }
  throw new Error(`verification link did not verify the account: ${text.slice(0, 160)}`);
}

/**
 * Step 5: create an API key with a random label and return the one-time secret.
 *
 * @param {import('playwright').Page} page
 * @param {string} name
 * @returns {Promise<string>} the `thk_live_…` key
 */
export async function createApiKey(page, name) {
  // Fast path: endpoint API langsung — kalau akun belum verify, responsnya
  // biasanya berisi "verify" hmm... tapi kalau berhasil, ada mintedPlaintext.
  const fast = await page
    .evaluate(() =>
      fetch("/api/keys", { credentials: "include" })
        .then((r) => r.json())
        .catch(() => null)
    )
    .catch(() => null);
  if (fast) {
    const k =
      (fast.mintedPlaintext ||
        (Array.isArray(fast.keys) &&
          fast.keys.length &&
          (fast.keys[0].mintedPlaintext || fast.keys[0].plaintext))) ||
      (fast.apiKey || fast.key || "");
    if (k) {
      log.ok(`API key via /api/keys fast-path (${String(k).slice(0, 16)}…)`);
      return String(k);
    }
  }

  // Fallback: UI flow penuh ("+ New key" -> isi label -> create).
  if (!/api-keys/.test(page.url())) {
    await page.goto(API_KEYS_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  }
  await sleep(1500);

  const before = await textOf(page);
  const existing = before.match(/thk_live_[A-Za-z0-9_-]{20,}/);
  if (existing) {
    log.ok("API key already present");
    return existing[0];
  }

  await clickAny(page, SEL.newKey, "newKey");
  await sleep(800);

  const labelInput = page
    .locator('input[type="text"], input:not([type="hidden"])')
    .first();
  if (await labelInput.count()) await labelInput.fill(name).catch(() => {});

  await Promise.all([
    page.waitForLoadState("domcontentloaded").catch(() => {}),
    clickAny(page, SEL.createKey, "createKey"),
  ]);
  await sleep(3000);

  const key = await page.evaluate(() => {
    const m = document.body.innerText.match(/thk_live_[A-Za-z0-9_-]{20,}/);
    return m ? m[0] : null;
  });
  if (!key) throw new Error("API key was not shown after creation (it is revealed only once)");
  log.ok("API key created");
  return key;
}

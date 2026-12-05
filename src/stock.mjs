#!/usr/bin/env node
/**
 * Auto-stock proxy: coleta de múltiplas fontes → filtra residenciais (descarta ASN
 * de hosting/datacenter) → verifica CONNECT no alvo (não só TCP) → abastece o pool.
 *
 *   node src/stock.mjs                 -> preenche pools/proxies.txt (config padrão)
 *   node src/stock.mjs 30              -> mínimo 30 ativos, continua até conseguir
 *   node src/stock.mjs 30 pools/auto.txt
 *
 * Fontes:
 *   1. ProxMint API — verificado a cada 30 min, alta qualidade.
 *   2. geonode API — com isp/org/asn/anonymityLevel → filtra hosting.
 *   3. Listas públicas frescas do GitHub (TheSpeedX, monosans, proxifly, proxyscrape, etc.).
 *   4. (opcional) arquivo local STOCK_SOURCES (uma URL por linha).
 *
 * Env:
 *   STOCK_RESIDENTIAL=1  -> salva apenas não-hosting (padrão: salva tudo, hosting vai para o fim)
 *   STOCK_TARGET_HOST    -> padrão tokenharbor.ai
 *   STOCK_TIMEOUT        -> timeout CONNECT por proxy em ms (padrão 8000)
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { loadConfig, abs } from "./config.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET_HOST = process.env.STOCK_TARGET_HOST || "tokenharbor.ai";
const TARGET_PORT = Number(process.env.STOCK_TARGET_PORT || 443);
const CONNECT_TIMEOUT = Number(process.env.STOCK_TIMEOUT || 8000);
const CONCURRENCY = 250;
const RESIDENTIAL_ONLY = process.env.STOCK_RESIDENTIAL === "1";

// ASN/ISP yang hampir pasti di-blocklist target — buang lebih awal.
const HOSTING_RE = /digitalocean|amazon|aws|google|microsoft|azure|ovh|hetzner|contabo|linode|akamai|vultr|alibaba|oracle|cloudflare|choopa|m247|leaseweb|colocrossing|psychz|hostwinds|hostinger|namecheap|racknerd|quadranet|ionos|gcore|scaleway|upcloud|tencent|huawei|kamatera|servers\.com|datacamp|hosting|datacenter|server|cloud|vps|colo|dedicated|internet solutions|lease|amsterdam|frankfurt|choopa llc/i;

const STATIC_SOURCES = [
  // === ProxMint — verificado a cada 30 min (alta qualidade) ===
  "https://raw.githubusercontent.com/proxmint/free-proxy-list/main/proxies/http.txt",
  "https://proxmint.com/api/free-proxies?protocol=http&format=txt",
  // === Monosans — atualizado a cada hora ===
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies_anonymous/http.txt",
  // === Proxifly — atualizado a cada 5 minutos ===
  "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.txt",
  // === TheSpeedX ===
  "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
  // === Roosterkid ===
  "https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt",
  // === ProxyScrape API ===
  "https://api.proxyscrape.com/v3/free-proxy-list/get?request=displayproxies&protocol=http&proxy_format=ipport&format=text&timeout=15000",
  // === Sunny9577 ===
  "https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/http_proxies.txt",
  // === Zloi — lista adicional ===
  "https://raw.githubusercontent.com/zloi-user/hideip.me/main/http.txt",
  // === ShiftyTR ===
  "https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt",
  "https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/https.txt",
  // === ErcinDedeoglu ===
  "https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/http.txt",
  // === Anonym0usWork1221 ===
  "https://raw.githubusercontent.com/Anonym0usWork1221/Free-Proxies/main/proxy_files/http_proxies.txt",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** ProxMint API — verificado a cada 30 min, alta qualidade. Return string[]. */
async function fetchProxMint() {
  const out = [];
  try {
    const r = await fetch("https://proxmint.com/api/free-proxies?protocol=http&format=json", {
      signal: AbortSignal.timeout(15000),
    });
    if (r.ok) {
      const j = await r.json();
      const list = Array.isArray(j) ? j : (j.proxies || j.data || []);
      for (const item of list) {
        const p = typeof item === "string" ? item : `${item.ip || item.host}:${item.port}`;
        if (/^\d{1,3}(\.\d{1,3}){3}:\d{2,5}$/.test(p)) out.push(p);
      }
      if (out.length) return out;
    }
  } catch { /* fallback to raw txt below */ }
  // fallback: formato txt
  try {
    const r = await fetch("https://proxmint.com/api/free-proxies?protocol=http&format=txt", {
      signal: AbortSignal.timeout(15000),
    });
    if (r.ok) {
      const t = await r.text();
      return t.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\d{1,3}(\.\d{1,3}){3}:\d{2,5}$/.test(l));
    }
  } catch { /* ignore */ }
  return out;
}

/** geonode API — página por página, até `total`. Return [{p, hosting}]. */
async function fetchGeonode() {
  const out = [];
  for (let page = 1; page <= 40; page++) {
    let j = null;
    try {
      const r = await fetch(
        `https://proxylist.geonode.com/api/proxy-list?limit=500&page=${page}&sort_by=lastChecked&sort_type=desc&protocols=http%2Chttps`,
        { signal: AbortSignal.timeout(20000) }
      );
      if (!r.ok) break;
      j = await r.json();
    } catch { break; }
    const data = j?.data || [];
    if (!data.length) break;
    for (const d of data) {
      const ip = d.ip, port = d.port;
      if (!ip || !port) continue;
      const meta = `${d.isp || ""} ${d.org || ""} ${d.asn || ""}`.toLowerCase();
      out.push({ p: `${ip}:${port}`, hosting: HOSTING_RE.test(meta) });
    }
    if (out.length >= (j.total || 0)) break;
    await sleep(150);
  }
  return out;
}

async function fetchStatic(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return [];
    const t = await r.text();
    return t.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\d{1,3}(\.\d{1,3}){3}:\d{2,5}$/.test(l));
  } catch { return []; }
}

/**
 * Verifica proxy em dois níveis:
 * 1. TCP conecta ao proxy (host:port)
 * 2. Proxy responde CONNECT 200 para o alvo
 * NÃO exige TLS handshake (proxy gratuito geralmente falha no TLS mas
 * funciona para o Playwright, que gerencia o TLS internamente via --proxy-server).
 */
function checkProxy(proxy) {
  return new Promise((resolveOne) => {
    const [h, p] = proxy.split(":");
    if (!h || !p || isNaN(Number(p)) || h.startsWith("127.") || h.startsWith("10.") || h.startsWith("192.168.") || h === "0.0.0.0" || h.startsWith("172.16.")) return resolveOne(false);
    const sock = net.connect(Number(p), h);
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      resolveOne(ok);
    };
    const timer = setTimeout(() => done(false), CONNECT_TIMEOUT);
    sock.setTimeout(CONNECT_TIMEOUT, () => done(false));
    sock.on("error", () => done(false));
    sock.on("connect", () => {
      // Envia CONNECT para verificar que o proxy aceita tunelamento HTTPS
      sock.write(`CONNECT ${TARGET_HOST}:${TARGET_PORT} HTTP/1.1\r\nHost: ${TARGET_HOST}:${TARGET_PORT}\r\nUser-Agent: Mozilla/5.0\r\n\r\n`);
    });
    let head = "";
    sock.on("data", (d) => {
      head += d.toString("latin1");
      if (!head.includes("\r\n")) return;
      // Aceita qualquer 2xx (geralmente 200) — o Playwright cuida do TLS
      if (/^HTTP\/1\.[01] 2\d\d/i.test(head)) return done(true);
      // Rejeita respostas de erro claras
      if (/^HTTP\/1\.[01] [45]\d\d/i.test(head)) return done(false);
      // Aguarda mais dados se ainda não tiver a linha de status completa
      if (head.length > 512) done(false);
    });
  });
}

/** Batch check; return array alive (urutan input). */
async function checkBatch(proxies) {
  const alive = [];
  let i = 0;
  const worker = async () => {
    while (i < proxies.length) {
      const idx = i++;
      if (await checkProxy(proxies[idx])) alive.push(proxies[idx]);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return alive;
}

async function main() {
  const minTarget = Number(process.argv[2]) || 0;
  const outArg = process.argv[3];
  const cfg = loadConfig();
  const outFile = abs(outArg || (typeof cfg.proxy?.file === "string" ? cfg.proxy.file : "pools/proxies.txt"));

  console.log(`🔍 Auto-stock proxy → ${outFile}`);
  console.log(`🌐 Verificando: ${TARGET_HOST}:${TARGET_PORT} (timeout ${CONNECT_TIMEOUT / 1000}s)`);
  console.log(`📋 Modo: ${RESIDENTIAL_ONLY ? "SÓ RESIDENCIAL" : "Todos (hosting por último)"}\n`);

  // 1. harvest — ProxMint + geonode (com metadata) + listas frescas
  console.log("📡 Buscando proxies das fontes...");
  const proxmint = await fetchProxMint();
  console.log(`  ProxMint:  ${proxmint.length} proxies`);

  const geo = await fetchGeonode();
  console.log(`  GeoNode:   ${geo.length} (residenciais: ${geo.filter((g) => !g.hosting).length})`);

  const extra = (await Promise.all(STATIC_SOURCES.map(fetchStatic))).flat();
  console.log(`  GitHub/API: ${extra.length} proxies de ${STATIC_SOURCES.length} fontes\n`);

  // 2. combina + deduplica (residential primeiro)
  const proxmintSet = new Set(proxmint);
  const resiSet = new Set(geo.filter((g) => !g.hosting).map((g) => g.p));
  const hostSet = new Set(geo.filter((g) => g.hosting).map((g) => g.p));
  const known = new Set([...proxmintSet, ...resiSet, ...hostSet, ...extra]);

  // 3. remove os que já estão no pool / banidos
  let existing = [];
  if (existsSync(outFile)) {
    existing = readFileSync(outFile, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }
  const bannedSet = new Set();
  const banFile = outFile.replace(/\.txt$/, "") + "-banned.txt";
  if (existsSync(banFile)) {
    for (const l of readFileSync(banFile, "utf8").split(/\r?\n/)) {
      const s = l.trim().split(" ")[0];
      if (s && !s.startsWith("#")) bannedSet.add(s);
    }
  }
  const inPool = new Set(existing.map((l) => l.split(":").slice(0, 2).join(":")));
  const isBanned = (p) => bannedSet.has(p) || bannedSet.has(p.split(":").slice(0, 2).join(":"));

  // ordem: ProxMint → residential → extras → hosting
  const order = [
    ...[...proxmintSet],
    ...[...resiSet].filter((p) => !proxmintSet.has(p)),
    ...[...known].filter((p) => !proxmintSet.has(p) && !resiSet.has(p) && !hostSet.has(p)),
    ...(RESIDENTIAL_ONLY ? [] : [...hostSet]),
  ];
  const cands = order.filter((p) => !inPool.has(p) && !isBanned(p));
  console.log(`📊 Pool existente: ${existing.length} · banidos: ${bannedSet.size} · candidatos novos: ${cands.length}\n`);

  // 4. verifica CONNECT — primeiro verifica o pool existente, depois top-up com candidatos novos.
  const report = (n, alive, total) =>
    console.log(`  ✅ verificou ${n} → ${alive} ativos (total verificado: ${total}${minTarget ? `/${minTarget}` : ""})`);

  let verified = [];
  if (existing.length) {
    console.log(`🔎 Re-verificando ${existing.length} proxies existentes...`);
    const aliveExisting = await checkBatch(existing);
    verified.push(...aliveExisting);
    console.log(`  Pool existente: ${existing.length} → ${aliveExisting.length} ativos\n`);
  }

  console.log(`🔎 Verificando candidatos novos...`);
  let added = [];
  while (cands.length > 0 && (minTarget === 0 || verified.length + added.length < minTarget)) {
    const slice = cands.splice(0, 400);
    const alive = await checkBatch(slice);
    added.push(...alive);
    report(slice.length, alive.length, verified.length + added.length);
    await sleep(200);
  }

  // 5. merge + salva (proxies mortos são removidos — arquivo fica só com ativos)
  const merged = [...verified, ...added].filter((l, i, arr) => arr.indexOf(l) === i && !isBanned(l));
  writeFileSync(outFile, merged.join("\n") + (merged.length ? "\n" : ""), "utf8");
  console.log(`\n✅ Pool final: ${merged.length} proxies ATIVOS em ${outFile} (+${added.length} novos)`);
}

main()
  .catch((e) => { console.error("fatal:", e.message); process.exit(1); })
  .finally(() => process.exit(0));
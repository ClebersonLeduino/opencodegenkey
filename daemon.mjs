import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

// Previne múltiplas instâncias concorrentes do daemon e oferece endpoint de saúde para o keep_alive.vbs
const healthServer = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/status") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ status: "ok", uptime: process.uptime() }));
  }
  res.writeHead(404);
  res.end();
});

healthServer.once("error", (err) => {
  if (err.code === "EADDRINUSE") {
    process.exit(0);
  }
});

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const configPath = join(__dirname, "watchdog-config.json");
const logPath = join(__dirname, "daemon.log");
const statusPath = join(__dirname, "status.json");

let config = JSON.parse(readFileSync(configPath, "utf8"));

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { appendFileSync(logPath, line + "\n", "utf8"); } catch (_) {}
}

let isGenerating = false;
let historyLog = []; // { time, count }
const startTime = Date.now();

function loadServersJson() {
  try {
    let raw = readFileSync(config.servers_json, "utf8");
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    return JSON.parse(raw);
  } catch (e) {
    log(`[ERRO] Falha ao ler servers.json: ${e.message}`);
    return null;
  }
}

function saveServersJson(cfgData) {
  try {
    writeFileSync(config.servers_json, JSON.stringify(cfgData, null, 2), "utf8");
  } catch (e) {
    log(`[ERRO] Falha ao salvar servers.json: ${e.message}`);
  }
}

/**
 * 1. Remove chaves com mais de 7 dias ou inválidas
 */
function cleanExpiredTokens(serversCfg) {
  const now = Date.now();
  const maxAgeMs = (config.expiry_days || 7) * 24 * 3600 * 1000;
  let removedCount = 0;

  for (const s of serversCfg.servers) {
    if (s.name.toLowerCase() === "harbortokens" || s.name.toLowerCase() === "tokenharbor") {
      const initialCount = (s.tokens || []).length;
      s.tokens = (s.tokens || []).filter(tok => {
        if (!tok.key || !tok.key.startsWith("thk_live_")) {
          removedCount++;
          return false;
        }
        if (tok.created_at) {
          const created = new Date(tok.created_at).getTime();
          if (!isNaN(created) && (now - created) > maxAgeMs) {
            log(`[EXPIRAÇÃO] Token ${tok.key.slice(0, 16)}... expirou (>7 dias). Removendo.`);
            removedCount++;
            return false;
          }
        }
        return true;
      });
    }
  }

  if (removedCount > 0) {
    saveServersJson(serversCfg);
    log(`[LIMPEZA] Total de ${removedCount} chaves expiradas/inválidas removidas.`);
  }

  return removedCount;
}

/**
 * 2. Sincroniza chaves recém-criadas da farm
 */
function syncFromFarm(serversCfg) {
  const accountsFile = join(config.farm_dir, "accounts.jsonl");
  if (!existsSync(accountsFile)) return 0;

  const now = Date.now();
  const maxAgeMs = (config.expiry_days || 7) * 24 * 3600 * 1000;

  const accounts = readFileSync(accountsFile, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
      try { return JSON.parse(line); } catch(_) { return null; }
    })
    .filter(Boolean);

  let added = 0;
  for (const s of serversCfg.servers) {
    if (s.name.toLowerCase() === "harbortokens" || s.name.toLowerCase() === "tokenharbor") {
      s.tokens = s.tokens || [];
      const existing = new Set(s.tokens.map(t => t.key));

      for (const acc of accounts) {
        if (!acc.api_key || !acc.api_key.startsWith("thk_live_")) continue;
        if (existing.has(acc.api_key)) continue;

        const created = acc.created_at ? new Date(acc.created_at).getTime() : now;
        if ((now - created) > maxAgeMs) continue; // ignora antigas

        s.tokens.push({
          key: acc.api_key,
          label: acc.key_name || acc.email || "harbor-token",
          created_at: acc.created_at || new Date().toISOString()
        });
        existing.add(acc.api_key);
        added++;
      }
    }
  }

  if (added > 0) {
    saveServersJson(serversCfg);
    log(`[SYNC] ${added} novas chaves da farm sincronizadas no proxy.`);
  }

  return added;
}

/**
 * 3. Calcula taxa de queima e ajusta meta dinâmica (10 a 30)
 */
function calculateBurnRateAndTarget(currentCount) {
  const now = Date.now();
  historyLog.push({ time: now, count: currentCount });

  // Mantém apenas histórico das últimas 2 horas
  const twoHoursAgo = now - (2 * 3600 * 1000);
  historyLog = historyLog.filter(h => h.time >= twoHoursAgo);

  let target = config.target_tokens_min || 10;
  let tokensConsumedPerHour = 0;

  if (historyLog.length >= 2) {
    const oldest = historyLog[0];
    const hoursElapsed = Math.max(0.05, (now - oldest.time) / (3600 * 1000));
    // Tokens consumidos são decréscimos não explicados por nova adição
    const diff = oldest.count - currentCount;
    if (diff > 0) {
      tokensConsumedPerHour = +(diff / hoursElapsed).toFixed(2);
    }
  }

  // Se taxa de queima for alta (> 2 tokens/hora), escala para 20 ou 30 chaves
  if (tokensConsumedPerHour >= 4) {
    target = Math.min(30, config.target_tokens_max || 30);
  } else if (tokensConsumedPerHour >= 1.5) {
    target = 20;
  } else {
    target = config.target_tokens_min || 10;
  }

  return { target, tokensConsumedPerHour };
}

/**
 * 4. Dispara geração em background com meta dinâmica
 */
async function triggerGeneration(target) {
  if (isGenerating) {
    log(`[AUTO-GEN] Gerador já em execução em segundo plano...`);
    return;
  }

  isGenerating = true;
  log(`[AUTO-GEN] Iniciando criação automática de chaves (Meta: ${target})...`);

  try {
    const proxyFile = join(config.farm_dir, "pools", "proxies.txt");
    let proxyCount = 0;
    if (existsSync(proxyFile)) {
      proxyCount = readFileSync(proxyFile, "utf8").split(/\r?\n/).filter(Boolean).length;
    }

    if (proxyCount < 2) {
      log(`[AUTO-GEN] Pool de proxies baixo (${proxyCount}). Buscando proxies ativos...`);
      const stockScript = join(config.farm_dir, "src", "stock.mjs");
      const stockChild = spawn(process.execPath, [stockScript, "5", proxyFile], {
        cwd: config.farm_dir,
        env: { ...process.env }
      });
      await new Promise((res) => stockChild.on("close", res));
      log(`[AUTO-GEN] Busca de proxies finalizada.`);
    }
  } catch (err) {
    log(`[AUTO-GEN] Erro ao verificar proxies: ${err.message}`);
  }

  const farmScript = join(config.farm_dir, "src", "core", "farm.mjs");
  const child = spawn(process.execPath, [farmScript, "--target", String(target)], {
    cwd: config.farm_dir,
    env: { ...process.env }
  });

  child.stdout?.on("data", (d) => {
    const msg = d.toString().trim();
    if (msg.includes("KEY") || msg.includes("selesai") || msg.includes("start")) {
      log(`[FARM] ${msg}`);
    }
  });

  child.on("close", (code) => {
    isGenerating = false;
    log(`[AUTO-GEN] Ciclo de criação finalizado (código ${code}). Sincronizando...`);
    const cfgData = loadServersJson();
    if (cfgData) {
      syncFromFarm(cfgData);
    }
  });

  child.on("error", (err) => {
    isGenerating = false;
    log(`[AUTO-GEN] Erro ao executar gerador: ${err.message}`);
  });
}

/**
 * Ciclo principal de monitoramento
 */
async function checkCycle() {
  try {
    const serversCfg = loadServersJson();
    if (!serversCfg) return;

    // 1. Limpa expirados
    cleanExpiredTokens(serversCfg);

    // 2. Sincroniza novos da farm
    syncFromFarm(serversCfg);

    // 3. Conta chaves ativas do harbortokens
    const harbor = serversCfg.servers.find(s => s.name.toLowerCase() === "harbortokens");
    const activeTokens = (harbor?.tokens || []).length;

    // 4. Calcula queima e meta
    const { target, tokensConsumedPerHour } = calculateBurnRateAndTarget(activeTokens);

    const now = Date.now();
    const tokenDetails = (harbor?.tokens || []).map(t => {
      const created = t.created_at ? new Date(t.created_at).getTime() : now;
      const ageHours = Math.max(0, (now - created) / (3600 * 1000));
      const ageDays = +(ageHours / 24).toFixed(1);
      const daysLeft = Math.max(0, +(7 - ageDays).toFixed(1));
      return {
        key: t.key.slice(0, 16) + "...",
        label: t.label,
        age_days: ageDays,
        days_left: daysLeft
      };
    });

    const hoursRemaining = tokensConsumedPerHour > 0
      ? +(activeTokens / tokensConsumedPerHour).toFixed(1)
      : 999;

    const statusObj = {
      active_tokens: activeTokens,
      dynamic_target: target,
      burn_rate_tokens_per_hour: tokensConsumedPerHour,
      estimated_hours_remaining: hoursRemaining,
      is_generating: isGenerating,
      last_check: new Date().toISOString(),
      tokens: tokenDetails
    };

    writeFileSync(statusPath, JSON.stringify(statusObj, null, 2), "utf8");

    // 5. Verifica se precisa reabastecer com antecedência
    // Reabastece se tokens ativos caírem abaixo de 70% da meta ou se restarem < 8 tokens
    const threshold = Math.max(5, Math.floor(target * 0.7));
    if (activeTokens < threshold && !isGenerating) {
      log(`[WATCHDOG] Chaves ativas (${activeTokens}) abaixo do limiar (${threshold}) para meta (${target}). Reabastecendo com antecedência!`);
      triggerGeneration(target);
    }
  } catch (e) {
    log(`[ERRO NO CICLO] ${e.message}`);
  }
}

process.on("uncaughtException", (err) => {
  log(`[UNCAUGHT EXCEPTION] ${err.message}`);
});
process.on("unhandledRejection", (reason) => {
  log(`[UNHANDLED REJECTION] ${reason}`);
});

healthServer.listen(8098, "127.0.0.1", () => {
  log("==================================================");
  log(" HarborTokens Auto-Gen & Watchdog Daemon v2.0 Iniciado");
  log(` Meta Base: ${config.target_tokens_min} | Máxima: ${config.target_tokens_max}`);
  log(` Expiração: ${config.expiry_days} dias | Checagem: a cada ${config.check_interval_seconds}s`);
  log("==================================================");

  // Executa primeira checagem após bind confirmado
  checkCycle();

  // Loop a cada intervalo configurado (default 60s)
  const intervalMs = (config.check_interval_seconds || 60) * 1000;
  setInterval(checkCycle, intervalMs);
});

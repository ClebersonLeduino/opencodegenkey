import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const configPath = join(__dirname, "config.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));

export function syncKeysToServersJson() {
  const accountsFile = join(config.farm_dir, "accounts.jsonl");
  const serversFile = config.servers_json;

  if (!existsSync(accountsFile) || !existsSync(serversFile)) {
    console.error("Arquivos de accounts ou servers.json não encontrados!");
    return 0;
  }

  const accounts = readFileSync(accountsFile, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
      try { return JSON.parse(line); } catch(_) { return null; }
    })
    .filter(Boolean);

  let serversCfg;
  try {
    let raw = readFileSync(serversFile, "utf8");
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    serversCfg = JSON.parse(raw);
  } catch (e) {
    console.error("Erro ao ler servers.json:", e.message);
    return 0;
  }

  const now = Date.now();
  const maxAgeMs = (config.expiry_days || 7) * 24 * 3600 * 1000;

  // Filtra chaves válidas e não expiradas (< 7 dias)
  const validAccounts = accounts.filter(a => {
    if (!a.api_key || !a.api_key.startsWith("thk_live_")) return false;
    if (a.created_at) {
      const created = new Date(a.created_at).getTime();
      if (!isNaN(created) && (now - created) > maxAgeMs) return false;
    }
    return true;
  });

  const formattedTokens = validAccounts.map(a => ({
    key: a.api_key,
    label: a.key_name || a.email || "harbor-token",
    created_at: a.created_at || new Date().toISOString()
  }));

  let harbor = serversCfg.servers.find(s => s.name.toLowerCase() === "harbortokens");
  if (!harbor) {
    harbor = {
      name: "harbortokens",
      base_url: "https://tokenharbor.ai",
      enabled: true,
      tokens: formattedTokens,
      models: []
    };
    serversCfg.servers.unshift(harbor);
  } else {
    // Mescla mantendo tokens ativos
    const existingKeys = new Set(harbor.tokens.map(t => t.key));
    for (const tok of formattedTokens) {
      if (!existingKeys.has(tok.key)) {
        harbor.tokens.push(tok);
      }
    }
  }

  // Mantém TokenHarbor alinhado
  let th = serversCfg.servers.find(s => s.name === "TokenHarbor");
  if (th) {
    th.tokens = harbor.tokens;
  }

  writeFileSync(serversFile, JSON.stringify(serversCfg, null, 2), "utf8");
  return harbor.tokens.length;
}

export async function runGenerator(targetTotal) {
  console.log(`[GENERATOR] Iniciando gerador com meta de ${targetTotal} chaves...`);
  const farmScript = join(config.farm_dir, "src", "core", "farm.mjs");

  return new Promise((res) => {
    const child = spawn(process.execPath, [farmScript, "--target", String(targetTotal)], {
      cwd: config.farm_dir,
      stdio: "inherit",
      env: { ...process.env }
    });

    child.on("close", (code) => {
      console.log(`[GENERATOR] Processo finalizado com código ${code}`);
      const count = syncKeysToServersJson();
      console.log(`[GENERATOR] Sincronização concluída! Total de chaves ativas no proxy: ${count}`);
      res(count);
    });

    child.on("error", (err) => {
      console.error(`[GENERATOR] Erro no subprocesso:`, err.message);
      res(0);
    });
  });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  let target = 10;
  const idx = process.argv.indexOf("--target");
  if (idx !== -1 && process.argv[idx + 1]) {
    target = parseInt(process.argv[idx + 1], 10) || 10;
  }
  runGenerator(target).then(() => process.exit(0));
}

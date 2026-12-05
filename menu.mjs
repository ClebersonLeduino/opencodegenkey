import readline from "node:readline";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import http from "node:http";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const configPath = join(__dirname, "config.json");
const statusPath = join(__dirname, "status.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function ask(q) {
  return new Promise((res) => rl.question(q, res));
}

function clearScreen() {
  console.clear();
}

function loadStatus() {
  try {
    if (existsSync(statusPath)) {
      return JSON.parse(readFileSync(statusPath, "utf8"));
    }
  } catch (_) {}
  return null;
}

function loadServers() {
  try {
    let raw = readFileSync(config.servers_json, "utf8");
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

async function showStatus() {
  clearScreen();
  console.log("===============================================================");
  console.log("        STATUS DO HARBORTOKENS & POOL DE CONTAS               ");
  console.log("===============================================================");

  const st = loadStatus();
  const serversCfg = loadServers();
  const harbor = serversCfg?.servers?.find(s => s.name.toLowerCase() === "harbortokens");
  const tokens = harbor?.tokens || [];

  console.log(`- Chaves no Proxy Ativo : ${tokens.length}`);
  if (st) {
    console.log(`- Meta Dinâmica Atual   : ${st.dynamic_target} chaves`);
    console.log(`- Consumo Estimado      : ${st.burn_rate_tokens_per_hour} chaves/hora`);
    console.log(`- Autonomia Estimada    : ${st.estimated_hours_remaining >= 900 ? "Ilimitada / Baixo uso" : st.estimated_hours_remaining + " horas"}`);
    console.log(`- Gerador em Execução?  : ${st.is_generating ? "SIM (Trabalhando em segundo plano)" : "NÃO (Em prontidão)"}`);
    console.log(`- Última Verificação    : ${new Date(st.last_check).toLocaleTimeString()}`);
  }

  console.log("\n--- Detalhes das Chaves Ativas ---");
  const now = Date.now();
  tokens.forEach((t, i) => {
    const created = t.created_at ? new Date(t.created_at).getTime() : now;
    const ageDays = +((now - created) / (1000 * 3600 * 24)).toFixed(1);
    const leftDays = Math.max(0, +(7 - ageDays).toFixed(1));
    const label = t.label ? `[${t.label}]` : "";
    console.log(` [${i + 1}] ${t.key.slice(0, 18)}... | Idade: ${ageDays}d | Restam: ${leftDays}d ${label}`);
  });

  console.log("===============================================================");
  await ask("\nPressione ENTER para voltar ao menu...");
}

async function generateKeys() {
  clearScreen();
  console.log("===============================================================");
  console.log("              GERADOR MANUAL DE HARBORTOKENS                  ");
  console.log("===============================================================");
  console.log("1. Gerar até ter 10 chaves (Meta Padrão)");
  console.log("2. Gerar até ter 15 chaves");
  console.log("3. Gerar até ter 20 chaves");
  console.log("4. Gerar até ter 30 chaves (Uso Intenso)");
  console.log("5. Quantidade personalizada");
  console.log("0. Cancelar");
  console.log("---------------------------------------------------------------");

  const opt = await ask("Escolha uma opção: ");
  let target = 0;
  if (opt === "1") target = 10;
  else if (opt === "2") target = 15;
  else if (opt === "3") target = 20;
  else if (opt === "4") target = 30;
  else if (opt === "5") {
    const c = await ask("Digite a quantidade total desejada: ");
    target = parseInt(c, 10) || 0;
  } else {
    return;
  }

  if (target <= 0) return;

  console.log(`\nIniciando geração até alcançar ${target} chaves...`);
  const genScript = join(__dirname, "generator.mjs");
  const child = spawn(process.execPath, [genScript, "--target", String(target)], {
    stdio: "inherit"
  });

  await new Promise(r => child.on("close", r));
  await ask("\nPressione ENTER para voltar ao menu...");
}

async function testTokens() {
  clearScreen();
  console.log("===============================================================");
  console.log("       TESTANDO HARBORTOKENS VIA PROXY (PORTA 8097)           ");
  console.log("===============================================================");

  const payload = JSON.stringify({
    model: "harbortokens/deepseek-v4.1-flash:free",
    messages: [{ role: "user", content: "Diga apenas: 'HARBORTOKENS OK'" }],
    max_tokens: 15
  });

  console.log("Enviando requisição de teste para http://127.0.0.1:8097/v1/chat/completions...");
  const start = Date.now();

  const req = http.request({
    hostname: "127.0.0.1",
    port: 8097,
    path: "/v1/chat/completions",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload)
    },
    timeout: 30000
  }, (res) => {
    let data = "";
    res.on("data", c => data += c);
    res.on("end", async () => {
      const ms = Date.now() - start;
      console.log(`Status HTTP: ${res.statusCode} (${ms}ms)`);
      try {
        const j = JSON.parse(data);
        if (res.statusCode === 200) {
          const content = j.choices?.[0]?.message?.content || "(Sem texto)";
          console.log("\n[SUCESSO] Resposta da IA:");
          console.log(`"${content.trim()}"`);
          console.log("\n✓ Proxy e rotação funcionando 100%!");
        } else {
          console.log("\n[FALHA] Resposta de erro:", j);
        }
      } catch (_) {
        console.log("Resposta bruta:", data);
      }
      await ask("\nPressione ENTER para voltar ao menu...");
    });
  });

  req.on("error", async (err) => {
    console.log(`\n[ERRO DE CONEXÃO] ${err.message}`);
    console.log("Verifique se o OAI-Proxy está rodando na porta 8097.");
    await ask("\nPressione ENTER para voltar ao menu...");
  });

  req.write(payload);
  req.end();
}

async function cleanExpired() {
  clearScreen();
  console.log("===============================================================");
  console.log("             LIMPEZA MANUAL DE CHAVES EXPIRADAS               ");
  console.log("===============================================================");

  const serversCfg = loadServers();
  if (!serversCfg) {
    console.log("Erro ao carregar servers.json");
    await ask("\nPressione ENTER para voltar...");
    return;
  }

  const now = Date.now();
  const maxAgeMs = (config.expiry_days || 7) * 24 * 3600 * 1000;
  let removed = 0;

  for (const s of serversCfg.servers) {
    if (s.name.toLowerCase() === "harbortokens" || s.name.toLowerCase() === "tokenharbor") {
      s.tokens = (s.tokens || []).filter(t => {
        if (!t.key || !t.key.startsWith("thk_live_")) { removed++; return false; }
        if (t.created_at) {
          const age = now - new Date(t.created_at).getTime();
          if (age > maxAgeMs) {
            console.log(`Removendo token expirado: ${t.key.slice(0, 18)}... (idade > 7 dias)`);
            removed++;
            return false;
          }
        }
        return true;
      });
    }
  }

  if (removed > 0) {
    writeFileSync(config.servers_json, JSON.stringify(serversCfg, null, 2), "utf8");
    console.log(`\nLimpeza concluída! ${removed} chaves removidas.`);
  } else {
    console.log("\nNenhuma chave expirada (>7 dias) encontrada. Todas estão saudáveis!");
  }

  await ask("\nPressione ENTER para voltar ao menu...");
}

async function startDaemon() {
  clearScreen();
  console.log("===============================================================");
  console.log("           INICIANDO DAEMON DE AUTO-CRIAÇÃO                   ");
  console.log("===============================================================");

  const daemonScript = join(__dirname, "daemon.mjs");
  const child = spawn(process.execPath, [daemonScript], {
    detached: true,
    stdio: "ignore"
  });
  child.unref();

  console.log("✓ Daemon iniciado em segundo plano com sucesso!");
  console.log("Ele irá monitorar o uso, limpar chaves a cada 7 dias e criar");
  console.log("novas chaves automaticamente com antecedência.");
  await ask("\nPressione ENTER para voltar ao menu...");
}

async function startProxy() {
  clearScreen();
  console.log("===============================================================");
  console.log("                INICIANDO OAI-PROXY (8097)                    ");
  console.log("===============================================================");

  const proxyScript = join(config.proxy_dir, "proxy.js");
  const child = spawn(process.execPath, [proxyScript], {
    cwd: config.proxy_dir,
    detached: true,
    stdio: "ignore"
  });
  child.unref();

  console.log("✓ OAI-Proxy iniciado em segundo plano na porta 8097!");
  await ask("\nPressione ENTER para voltar ao menu...");
}

async function mainMenu() {
  while (true) {
    clearScreen();
    console.log("===============================================================");
    console.log("           OPENCODE - GERENCIADOR DE HARBORTOKENS             ");
    console.log("===============================================================");
    console.log("1. Ver Status do Pool e Autonomia");
    console.log("2. Gerar Tokens Agora (Manual: 5, 10, 20, 30)");
    console.log("3. Testar Conectividade com a IA (Chat Real)");
    console.log("4. Limpar Chaves Expiradas (>7 dias)");
    console.log("5. Iniciar / Reiniciar Daemon Automático (Segundo Plano)");
    console.log("6. Iniciar / Reiniciar OAI-Proxy (Porta 8097)");
    console.log("0. Sair");
    console.log("===============================================================");

    const ans = await ask("Escolha uma opção [0-6]: ");
    if (ans === "1") await showStatus();
    else if (ans === "2") await generateKeys();
    else if (ans === "3") await testTokens();
    else if (ans === "4") await cleanExpired();
    else if (ans === "5") await startDaemon();
    else if (ans === "6") await startProxy();
    else if (ans === "0") {
      clearScreen();
      console.log("Até logo!");
      rl.close();
      process.exit(0);
    }
  }
}

mainMenu();

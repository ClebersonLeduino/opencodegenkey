#!/usr/bin/env node
/**
 * tokenharbor-farm — Interface interativa (menu + dashboard ao vivo).
 *
 * Fluxo de entrada:
 *   - modo MENU      : digite número [0-9] + Enter (ação direta / entra em prompt)
 *   - modo PROMPT    : digite valor + Enter (Backspace apaga, Esc cancela)
 *   - modo DASHBOARD : [s] parar, [q] sair
 *
 * Ao iniciar: busca proxies automaticamente se o pool estiver vazio.
 */

import { readFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, saveConfig } from "./config.mjs";
import { onEvent } from "./events.mjs";
import { Farm } from "./core/farm.mjs";
import { clearLogsOnStart, logFarm } from "./utils/logs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ESC = "\x1b[";
const C = {
  reset: ESC + "0m", bold: ESC + "1m", dim: ESC + "2m",
  red: ESC + "31m", green: ESC + "32m", yellow: ESC + "33m",
  blue: ESC + "34m", cyan: ESC + "36m", gray: ESC + "90m",
  magenta: ESC + "35m",
};
const hideCursor = () => process.stdout.write(ESC + "?25l");
const showCursor = () => process.stdout.write(ESC + "?25h");
const clearScreen = () => process.stdout.write(ESC + "2J" + ESC + "H");
const ENTER_ALT = ESC + "?1049h";
const LEAVE_ALT = ESC + "?1049l";

// Throttle render: coalesce em no máximo 1 render por 60ms
let dirty = false;
let renderTimer = null;
function scheduleRender() {
  if (dirty) return;
  dirty = true;
  renderTimer = setTimeout(() => {
    dirty = false;
    renderTimer = null;
    render();
  }, 60);
}

let cfg = loadConfig();
let farm = null;
let farmBusy = false;
let farmStartedAt = 0;

let mode = "menu";       // menu | prompt | dashboard | booting
let promptField = null;
let promptInitial = "";
let promptInput = "";
let menuBuf = "";
let bootMsg = "Inicializando...";

const events = [];
const MAX_EVENTS = 10;

// ---------- campos de prompt ----------
const PROMPTS = {
  proxyFile: {
    label: "📂 Arquivo de proxies (caminho relativo/absoluto). Ex: pools/proxies.txt",
    parse: (v) => { const s = v.trim(); if (!s) throw new Error("caminho não pode ser vazio"); return s; },
    apply: (v) => { cfg.proxy.file = v; saveConfig(); },
  },
  workerCount: {
    label: "⚙️  Número de workers (1-50)",
    parse: (v) => { const n = parseInt(v, 10); if (!n || n < 1 || n > 50) throw new Error("deve ser número de 1-50"); return n; },
    apply: (v) => { cfg.worker.count = v; saveConfig(); },
  },
  keysFile: {
    label: "📄 Arquivo de saída das keys. Ex: keys.txt",
    parse: (v) => v.trim() || "keys.txt",
    apply: (v) => { cfg.output.keysFile = v; saveConfig(); },
  },
  accountsFile: {
    label: "📄 Arquivo de saída das contas. Ex: accounts.jsonl",
    parse: (v) => v.trim() || "accounts.jsonl",
    apply: (v) => { cfg.output.accountsFile = v; saveConfig(); },
  },
  target: {
    label: "🎯 Quantas keys criar? (0 = rodar até parar manualmente, N = parar ao atingir N keys). Ex: 10",
    parse: (v) => { const n = parseInt(v, 10); if (Number.isNaN(n) || n < 0) throw new Error("deve ser número >= 0"); return n; },
    apply: (v) => { cfg.rotateip.target = v; saveConfig(); },
  },
};

// ---------- resumo de evento ----------
function summarize(ev) {
  switch (ev.type) {
    case "key-found":    return `${C.green}🔑 KEY ${(ev.api_key || "").slice(0, 24)}… via ${ev.proxy}${C.reset}`;
    case "proxy-banned": return `${C.red}🚫 banido ${ev.proxy}${C.reset}`;
    case "proxy-cool":   return `${C.yellow}⏳ cooldown ${ev.proxy} (${ev.level})${C.reset}`;
    case "worker-start": return `${C.cyan}▶ worker ${ev.worker} iniciado (${ev.proxyCount} proxies)${C.reset}`;
    case "worker-done":  return `${C.dim}■ worker ${ev.worker} finalizado (${ev.done} keys)${C.reset}`;
    case "attempt-fail": return `${C.gray}✘ ${ev.kind}${C.reset}`;
    case "error":        return `${C.red}❌ ${ev.message}${C.reset}`;
    case "notice":       return `${C.blue}ℹ ${ev.message}${C.reset}`;
    default: return null;
  }
}

function pushEvent(ev) {
  const s = summarize(ev);
  if (s) { events.push(s); if (events.length > MAX_EVENTS) events.shift(); }
}

// ---------- input ----------
let tty = true;
try { process.stdin.setRawMode(true); } catch { tty = false; }
process.stdin.resume();
process.stdin.setEncoding("utf8");

function onKey(chunk) {
  for (const ch of chunk) {
    if (ch === "\u0003") process.exit(0); // ctrl-c
    if (mode === "booting") continue;     // bloqueia input durante boot
    if (mode === "prompt") {
      if (ch === "\r" || ch === "\n") return confirmPrompt();
      if (ch === "\x7f" || ch === "\x08") { promptInput = promptInput.slice(0, -1); }
      else if (ch === "\u001b") { promptInput = ""; mode = "menu"; }
      else if (ch >= " " && ch !== "\u001b") promptInput += ch;
      render();
      continue;
    }
    if (mode === "dashboard") {
      if (ch === "s" || ch === "S") { if (farm) farm.stop(); }
      if (ch === "q" || ch === "Q") process.exit(0);
      continue;
    }
    // menu
    if (ch === "q" || ch === "Q") process.exit(0);
    if (ch === "s" || ch === "S") { if (farm) farm.stop(); }
    if (ch === "i" || ch === "I") { cfg.router.autoImport = !cfg.router.autoImport; saveConfig(); render(); continue; }
    if (ch === "r" || ch === "R") { cfg.proxy.autoStock = !cfg.proxy.autoStock; saveConfig(); render(); continue; }
    if (ch === "\r" || ch === "\n") { flushMenu(); continue; }
    if (ch >= "0" && ch <= "9") { menuBuf += ch; render(); }
  }
}
process.stdin.on("data", onKey);

function flushMenu() {
  const n = parseInt(menuBuf, 10);
  menuBuf = "";
  if (!Number.isNaN(n)) handleMenu(n);
  render();
}

function handleMenu(n) {
  switch (n) {
    case 1: cfg.proxy.enabled = !cfg.proxy.enabled; saveConfig(); break;
    case 2: enterPrompt("proxyFile", cfg.proxy.file); break;
    case 3: enterPrompt("workerCount", String(cfg.worker.count)); break;
    case 4: {
      const order = ["auto", "tempmail-lol", "mail-tm", "guerrillamail", "supermail", "tempmailc", "temp-email-dev"];
      const i = order.indexOf(cfg.worker.inboxProvider);
      cfg.worker.inboxProvider = order[(i + 1) % order.length];
      saveConfig();
      break;
    }
    case 5: cfg.worker.hybridOff = !cfg.worker.hybridOff; saveConfig(); break;
    case 6: enterPrompt("keysFile", cfg.output.keysFile); break;
    case 7: enterPrompt("accountsFile", cfg.output.accountsFile); break;
    case 8: enterPrompt("target", String(cfg.rotateip.target)); break;  // 🎯 QUANTAS KEYS
    case 0: stockProxy(); break;
    case 9: startFarm(); break;
    default: break;
  }
}

function enterPrompt(field, initial) {
  promptField = field;
  promptInitial = initial || "";
  promptInput = "";
  mode = "prompt";
  render();
}

function confirmPrompt() {
  const f = PROMPTS[promptField];
  const raw = promptInput.trim() === "" ? promptInitial : promptInput;
  try {
    const v = f.parse(raw);
    f.apply(v);
    mode = "menu";
  } catch (e) {
    events.push(`${C.red}⚠ ${e.message}${C.reset}`);
    if (events.length > MAX_EVENTS) events.shift();
    mode = "menu";
  }
  render();
}

// ---------- render ----------
function poolCount() {
  try {
    const p = resolve(ROOT, cfg.proxy.file);
    if (!existsSync(p)) return 0;
    return readFileSync(p, "utf8").split(/\r?\n/).filter((l) => l.trim()).length;
  } catch { return 0; }
}

function countKeys() {
  try {
    const p = resolve(ROOT, cfg.output.keysFile);
    if (!existsSync(p)) return 0;
    return readFileSync(p, "utf8").split(/\r?\n/).filter((l) => l.startsWith("thk_live_")).length;
  } catch { return 0; }
}

function countBanned() {
  try {
    const p = resolve(ROOT, cfg.proxy.file.replace(/\.txt$/, "") + "-banned.txt");
    if (!existsSync(p)) return 0;
    return readFileSync(p, "utf8").split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#")).length;
  } catch { return 0; }
}

function countCooldown() {
  try {
    const p = resolve(ROOT, cfg.proxy.file.replace(/\.txt$/, "") + "-cooldown.txt");
    if (!existsSync(p)) return 0;
    const now = Date.now();
    return readFileSync(p, "utf8")
      .split(/\r?\n/)
      .filter((l) => {
        if (!l.trim()) return false;
        const m = l.match(/(\d{10,})/);
        if (!m) return false;
        return Number(m[1]) > now;
      }).length;
  } catch { return 0; }
}

function poolAlive() {
  const total = poolCount();
  if (!total) return 0;
  return Math.max(0, total - countBanned() - countCooldown());
}

function fmtDur(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m${String(s % 60).padStart(2, "0")}s`;
}

function banner() {
  return C.bold + "🛰  TOKENHARBOR-FARM" + C.reset + C.dim + " v1.0.0" + C.reset;
}

function render() {
  clearScreen();
  if (!tty) { renderStatic(); return; }
  if (mode === "booting") renderBooting();
  else if (mode === "prompt") renderPrompt();
  else if (mode === "dashboard") renderDashboard();
  else renderMenu();
}

function renderStatic() {
  let s = banner() + "\n\n";
  s += `  Proxy: ${cfg.proxy.enabled ? "ON" : "OFF"} | workers: ${cfg.worker.count} | alvo: ${cfg.rotateip.target || "∞"}\n`;
  s += `  keys: ${countKeys()}\n`;
  process.stdout.write(s + "\n");
}

function renderBooting() {
  let s = banner() + "\n\n";
  s += `${C.cyan}  🔄 ${bootMsg}${C.reset}\n\n`;
  s += C.dim + "  Aguarde, buscando proxies automaticamente..." + C.reset + "\n";
  process.stdout.write(s + "\n");
  hideCursor();
}

function renderMenu() {
  const keys = countKeys();
  const tgt = cfg.rotateip.target;
  let s = banner() + "\n\n";
  s += `${C.bold}── Configurações ──${C.reset} ${sep().slice(0, Math.max(termWidth() - 20, 10))}\n`;
  s += ` 1. Proxy           ${cfg.proxy.enabled ? C.green + "ON " : C.red + "OFF"}${C.reset}${cfg.proxy.enabled ? ` (${poolCount()} proxies no pool, ${poolAlive()} ativos)` : " (IP direto)"}\n`;
  s += ` 2. Arquivo proxy   ${trunc(cfg.proxy.file, Math.max(termWidth() - 21, 20))}\n`;
  s += ` 3. Workers         ${cfg.worker.count}\n`;
  s += ` 4. Email provider  ${cfg.worker.inboxProvider}\n`;
  s += ` 5. Modo híbrido    ${cfg.worker.hybridOff ? C.red + "OFF (proxy p/ tudo)" : C.green + "ON  (recomendado)"}${C.reset}\n`;
  s += `\n${C.bold}── 🎯 Meta de keys ──${C.reset}\n`;
  s += ` 8. ${C.magenta}${C.bold}Quantas keys criar${C.reset}  ${tgt === 0 ? C.yellow + "∞ (rodar até parar)" : C.green + tgt + " keys"}${C.reset}\n`;
  s += `    ${C.dim}Keys já criadas: ${keys}${C.reset}\n`;
  s += `\n${C.bold}── Saída ──${C.reset}\n`;
  s += ` 6. Arquivo keys    ${trunc(cfg.output.keysFile, Math.max(termWidth() - 21, 20))}\n`;
  s += ` 7. Arquivo contas  ${trunc(cfg.output.accountsFile, Math.max(termWidth() - 21, 20))}\n`;
  s += ` I. Auto-importar → 9router    ${cfg.router.autoImport ? C.green + "ON" : C.red + "OFF"}${C.reset}\n`;
  s += ` R. Auto-restock proxy         ${cfg.proxy.autoStock ? C.green + "ON" : C.red + "OFF"}${C.reset}\n`;
  s += `\n${C.bold}── Ações ──${C.reset} ${sep().slice(0, Math.max(termWidth() - 12, 10))}\n`;
  s += ` 0. ${C.cyan}Buscar proxies${C.reset}   (busca + verifica ativos + abastece pool)\n`;
  s += ` ${C.green}9. ▶ INICIAR farm${C.reset}  (cria ${tgt > 0 ? tgt + " keys" : "keys até parar"})\n`;
  s += ` S. Parar   Q. Sair\n`;
  if (events.length) {
    s += `\n${C.bold}── Últimos eventos ──${C.reset}\n`;
    for (const e of events.slice(-6)) s += "  " + trunc(e, Math.max(termWidth() - 4, 20)) + "\n";
  }
  s += "\n" + C.gray + "Digite o número + Enter" + C.reset;
  if (menuBuf) s += "\n\n" + C.yellow + "> " + menuBuf + C.reset;
  process.stdout.write(s + "\n");
  hideCursor();
}

function renderPrompt() {
  const f = PROMPTS[promptField];
  let s = banner() + "\n\n";
  s += C.bold + f.label + C.reset + "\n\n";
  s += "> " + (promptInput || C.gray + promptInitial + C.reset) + C.dim + "▌" + C.reset + "\n\n";
  s += C.gray + "Enter = salvar (vazio = manter valor atual)   Backspace = apagar   Esc = cancelar" + C.reset + "\n";
  process.stdout.write(s);
  showCursor();
}

// State da tabela live por worker
const workerRows = new Map(); // wid -> { ip, step, note, since, status }

function setWorkerStep(ev) {
  const wid = ev.worker || 0;
  const row = workerRows.get(wid) || { ip: "", step: "…", note: "", since: Date.now(), status: "idle" };
  if (ev.type === "step") {
    row.ip = ev.ip || row.ip;
    row.step = ev.step || row.step;
    row.note = ev.note || "";
    row.since = ev.ts || Date.now();
    row.status = "work";
  } else if (ev.type === "worker-start") {
    row.ip = ev.proxyCount ? "…" : "(direto)";
    row.step = "Iniciando";
    row.since = ev.ts || Date.now();
    row.status = "work";
  } else if (ev.type === "key-found") {
    row.step = "✅ KEY!";
    row.note = (ev.api_key || "").slice(0, 20);
    row.status = "done";
  } else if (ev.type === "attempt-fail") {
    row.step = "✘ " + (ev.kind || "falha");
    row.note = "";
    row.status = "fail";
  } else if (ev.type === "worker-done") {
    row.step = "Finalizado";
    row.status = "idle";
  } else if (ev.type === "alive") {
    row.lastAlive = ev.ts || Date.now();
  }
  workerRows.set(wid, row);
}

function isHung(row) {
  if (row.status !== "work") return false;
  const last = row.lastAlive || row.since;
  return last && Date.now() - last > 120000;
}

function fmtElapsed(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}s`;
}

function pad(s, n) { s = String(s); return s.length >= n ? s : s + " ".repeat(n - s.length); }

function termWidth() {
  const w = process.stdout.columns;
  return w && w > 40 ? w : 80;
}
function trunc(s, n) {
  s = String(s);
  if (s.length <= n) return s;
  return s.slice(0, Math.max(1, n - 1)) + "…";
}
function sep() { return "─".repeat(Math.max(termWidth() - 1, 20)); }

function renderDashboard() {
  const keys = countKeys();
  const W = termWidth();
  const wIp = Math.max(12, Math.floor(W * 0.30));
  const wStep = Math.max(10, Math.floor(W * 0.20));
  const wNote = Math.max(8, W - (4 + 3 + wIp + 3 + wStep + 3 + 8 + 1));
  const wTime = 8;
  const tgt = cfg.rotateip.target || "∞";
  const elapsed = farmStartedAt ? Date.now() - farmStartedAt : 0;
  const rate = elapsed > 5000 ? ((keys / elapsed) * 3600000).toFixed(0) : "-";
  const done = [...workerRows.values()].filter((r) => r.status === "done").length;
  const alive = [...workerRows.values()].filter((r) => r.status === "work" && !isHung(r)).length;
  const hung = [...workerRows.values()].filter((r) => r.status === "work" && isHung(r)).length;

  let s = banner() + "\n\n";
  const statPad = Math.max(termWidth() - 4, 30);
  const pTotal = poolCount();
  const pAlive = poolAlive();
  const pBan = countBanned();
  const pCool = countCooldown();
  s += `  ${C.bold}🔑 ${keys}/${tgt}${C.reset}  ${C.green}▲ ${rate}/h${C.reset}  ${C.dim}${fmtDur(elapsed)}${C.reset}`;
  s += `  ${C.gray}🗂 ${pTotal}${C.reset}` + (pTotal ? ` ${C.green}🟢 ${pAlive}${C.reset}` : "") + ` ${C.red}🚫 ${pBan}${C.reset}  ${C.yellow}⏳ ${pCool}${C.reset}`;
  s += `  ${C.cyan}▸ ${cfg.worker.inboxProvider}${C.reset}  ` + (farmBusy ? C.green + "● RODANDO" : C.yellow + "○ PARADO") + C.reset + "\n";
  s += `  ${C.dim}${"─".repeat(statPad)}${C.reset}\n`;
  s += `${C.bold}${pad("W", 2)}   ${pad("IP", wIp)} ${pad("Status", wStep)} ${pad("Detalhe", wNote)} ${pad("Tempo", wTime)}  ${C.dim}${alive} ativos / ${done} prontos${hung ? C.red + ` / ${hung} travados` : ""}${C.reset}\n`;
  s += sep() + "\n";
  const ws = [...workerRows.keys()].sort((a, b) => a - b);
  if (!ws.length) s += C.gray + "  (aguardando workers…)" + C.reset + "\n";
  for (const wid of ws) {
    const r = workerRows.get(wid);
    const hungRow = isHung(r);
    const color = r.status === "done" ? C.green : r.status === "fail" ? C.red : hungRow ? C.red : r.status === "idle" ? C.gray : C.cyan;
    const stepTxt = hungRow ? "⚠ TRAVADO" : r.step;
    const timeTxt = hungRow ? ">2m" : fmtElapsed(r.since);
    s += `${pad(wid, 2)}   ${pad(trunc(r.ip || "...", wIp), wIp)} ${color}${pad(trunc(stepTxt, wStep), wStep)}${C.reset} ${pad(trunc(r.note || "", wNote), wNote)} ${pad(timeTxt, wTime)}\n`;
  }
  s += "\n" + C.gray + "[s] parar   [q] sair" + C.reset;
  process.stdout.write(s + "\n");
  hideCursor();
}

// ---------- farm ----------
function stockProxy(minAlive = 50) {
  if (farmBusy) return;
  mode = "dashboard";
  hideCursor();
  const child = spawn(process.execPath, [resolve(ROOT, "src/stock.mjs"), String(minAlive), cfg.proxy.file], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buf = "";
  const paint = () => {
    clearScreen();
    let s = banner() + "\n\n" + C.cyan + "  🔄 Buscando proxies…" + C.reset + "\n\n";
    s += buf.split("\n").slice(-20).map((l) => "  " + l).join("\n");
    s += "\n\n" + C.gray + "(finaliza automaticamente e volta ao menu)" + C.reset;
    process.stdout.write(s + "\n");
  };
  child.stdout.on("data", (d) => { buf += d.toString(); paint(); });
  child.stderr.on("data", (d) => { buf += d.toString(); paint(); });
  child.on("exit", () => {
    paint();
    setTimeout(() => { mode = "menu"; render(); }, 1500);
  });
}

async function startFarm() {
  if (farmBusy) return;
  farmBusy = true;
  farmStartedAt = Date.now();
  mode = "dashboard";
  events.length = 0;
  workerRows.clear();
  clearLogsOnStart();

  // Auto-stock ao iniciar se pool estiver vazio/pequeno e autoStock estiver ON
  if (cfg.proxy.enabled && cfg.proxy.autoStock !== false && poolCount() < 5) {
    logFarm("pool pequeno — buscando proxies antes de iniciar…");
    await new Promise((resolveStock) => {
      const child = spawn(process.execPath, [resolve(ROOT, "src/stock.mjs"), "30", cfg.proxy.file], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.on("data", (d) => logFarm(d.toString().trim()));
      child.stderr.on("data", (d) => logFarm(d.toString().trim()));
      child.on("exit", resolveStock);
    });
  }

  farm = new Farm(cfg);
  const unsub = onEvent((ev) => {
    setWorkerStep(ev);
    pushEvent(ev);
    if (ev.type === "key-found") logFarm(`KEY ${ev.api_key} via ${ev.proxy}`);
    if (ev.type === "attempt-fail") logFarm(`FALHA ${ev.kind} ${ev.proxy || ""}`);
    if (ev.type === "proxy-banned") logFarm(`BANIDO ${ev.proxy}`);
    scheduleRender();
  });

  try {
    await farm.run();
  } catch (e) {
    pushEvent({ type: "error", message: String(e.message || e) });
  } finally {
    unsub();
    farmBusy = false;
    farm = null;
    mode = "menu";
    render();
  }
}

// ---------- boot automático de proxy ----------
async function autoBootProxy() {
  if (!cfg.proxy.enabled) return;
  const pool = poolCount();
  if (pool >= 10) return; // pool já tem proxies suficientes — pula

  mode = "booting";
  render();

  const minTarget = 30;
  bootMsg = `Buscando proxies (mínimo ${minTarget})...`;
  render();

  await new Promise((res) => {
    const child = spawn(process.execPath, [resolve(ROOT, "src/stock.mjs"), String(minTarget), cfg.proxy.file], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let lastLine = "";
    child.stdout.on("data", (d) => {
      lastLine = d.toString().trim().split("\n").pop() || lastLine;
      bootMsg = lastLine.slice(0, 70);
      render();
    });
    child.stderr.on("data", (d) => {
      lastLine = d.toString().trim().split("\n").pop() || lastLine;
    });
    child.on("exit", res);
  });

  mode = "menu";
}

// ---------- inicialização ----------
hideCursor();
process.stdout.write(ENTER_ALT);
process.on("exit", () => {
  showCursor();
  process.stdout.write(LEAVE_ALT);
});
process.stdout.on("resize", () => scheduleRender());

// Inicializa: busca proxies automaticamente se necessário, depois mostra menu
(async () => {
  try {
    await autoBootProxy();
  } catch (e) {
    // falha no boot não impede o menu de abrir
  }
  render();
})();

// tick de 1s para atualizar elapsed no dashboard
setInterval(() => { if (mode === "dashboard") scheduleRender(); }, 1000);

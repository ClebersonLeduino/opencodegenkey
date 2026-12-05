import https from "node:https";
import http from "node:http";
import fs from "node:fs";

const keys = fs.readFileSync("./keys_ok.txt", "utf8").split(/\r?\n/).filter(Boolean);
const cool = new Map();
let cur = null, curSince = 0, i = 0;
const STICKY = 10 * 60e3;

const pick = () => {
  const now = Date.now();
  if (cur && now - curSince < STICKY && !(cool.get(cur) > now)) return cur;
  for (let n = 0; n < keys.length; n++) {
    const k = keys[i++ % keys.length];
    if (!(cool.get(k) > now)) { cur = k; curSince = now; return k; }
  }
  return null;
};

http.createServer((req, res) => {
  const k = pick();
  if (!k) { res.writeHead(429).end('{"error":"todas as chaves em cooldown"}'); return; }

  const up = https.request(
    { hostname: "tokenharbor.ai", port: 443, path: req.url, method: req.method,
      headers: { ...req.headers, host: "tokenharbor.ai", authorization: `Bearer ${k}` } },
    (r) => {
      res.writeHead(r.statusCode, r.headers);
      if (r.statusCode === 429) {
        let body = "";
        r.on("data", (c) => body += c);
        r.on("end", () => {
          const cota = /allowance|exhaust|quota|7.day/i.test(body);
          cool.set(k, Date.now() + (cota ? 7 * 24 * 3600e3 : 60e3));
          if (k === cur) cur = null;
          console.log(`${cota ? "cota esgotada" : "throttle"}: ${k.slice(0, 12)}...`);
        });
      }
      r.pipe(res);
    }
  );
  up.on("error", (e) => res.writeHead(502).end(JSON.stringify({ error: e.message })));
  req.pipe(up);
}).listen(8787, "127.0.0.1", () => console.log(`${keys.length} chaves no pool em :8787`));

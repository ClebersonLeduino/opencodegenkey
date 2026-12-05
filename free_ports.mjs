import { execSync } from "node:child_process";

for (const p of [8097, 8098]) {
  try {
    const raw = execSync("netstat -ano").toString();
    for (const line of raw.split(/\r?\n/)) {
      if (line.includes(`:${p} `) && line.includes("LISTENING")) {
        const parts = line.trim().split(/\s+/);
        const pid = parts[parts.length - 1];
        if (pid && pid !== "0" && pid !== String(process.pid)) {
          console.log(`Killing PID ${pid} for port ${p}`);
          try { execSync(`taskkill /F /PID ${pid}`); } catch (_) {}
        }
      }
    }
  } catch (_) {}
}
console.log("Ports freed.");

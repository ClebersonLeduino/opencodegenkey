#!/usr/bin/env node
// TinyProxy wrapper: sobe instância em 18081 com LD_LIBRARY_PATH correto
// Requer tinyproxy instalado no Termux (já está) + adb forward tcp:18081 tcp:18081

import { spawn } from "node:child_process";

const ADB = "adb";
const TINYPROXY_CMD = "/data/data/com.termux/files/usr/bin/tinyproxy";
const CONF = "/data/data/com.termux/files/usr/etc/tinyproxy/tinyproxy_18081.conf";
const LIBPATH = "/data/data/com.termux/files/usr/lib";

function run() {
  const args = [
    "shell", "su", "-c",
    `LD_LIBRARY_PATH=${LIBPATH} ${TINYPROXY_CMD} -c ${CONF} -d`
  ];
  const child = spawn(ADB, args, { stdio: "inherit" });
  child.on("exit", (code) => {
    console.log(`tinyproxy 18081 exited with code ${code}`);
    setTimeout(run, 5000); // restart on crash
  });
}

console.log("Starting tinyproxy on 18081 via ADB...");
run();

// Keep process alive
setInterval(() => {}, 1000 * 60 * 60);
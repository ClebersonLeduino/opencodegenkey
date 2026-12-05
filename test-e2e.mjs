import http from "node:http";

async function request(path, payload) {
  return new Promise((resolve, reject) => {
    const isPost = !!payload;
    const data = payload ? JSON.stringify(payload) : null;
    const req = http.request({
      hostname: "127.0.0.1",
      port: 8097,
      path,
      method: isPost ? "POST" : "GET",
      headers: isPost ? {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data)
      } : {}
    }, (res) => {
      let body = "";
      res.on("data", c => body += c);
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch (_) {
          resolve({ status: res.statusCode, raw: body });
        }
      });
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

async function runTest() {
  console.log("=== TESTE DE INTEGRAÇÃO HARBORTOKENS ===");
  try {
    console.log("1. Testando /health...");
    const health = await request("/health");
    console.log("Health OK:", health.status === 200, "Servers:", health.data?.servers, "Tokens:", health.data?.total_tokens);

    console.log("2. Testando /v1/models...");
    const models = await request("/v1/models");
    const harborModels = (models.data?.data || []).filter(m => m.id.includes("harbor") || m.owned_by?.includes("harbor"));
    console.log("Modelos Harbor encontrados:", harborModels.length);

    console.log("3. Testando Chat Completion com harbortokens/deepseek-v4.1-flash:free...");
    const chat = await request("/v1/chat/completions", {
      model: "harbortokens/deepseek-v4.1-flash:free",
      messages: [{ role: "user", content: "Responda apenas: 'TESTE_HARBOR_OK'" }],
      max_tokens: 15
    });

    console.log("Chat status:", chat.status);
    console.log("Resposta IA:", chat.data?.choices?.[0]?.message?.content?.trim());

    if (chat.status === 200) {
      console.log("\n>>> SUCESSO TOTAL! harborTokens integrado e funcionando no OpenCode!");
    } else {
      console.log("\n>>> Erro no chat:", chat);
    }
  } catch (err) {
    console.error("Erro durante o teste:", err.message);
  }
}

runTest();

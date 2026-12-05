# opencodegenkey

Farm de chaves de API do TokenHarbor (tokenharbor.ai), com UI de terminal, fluxo híbrido e pool de proxies com cooldown em camadas. Roda em Windows e em Linux/VPS.

## Requisitos

- Node.js 18+
- Chromium ou Edge instalado (o `setup.cmd` cuida disso)
- Egresso válido: celular em 4G, proxy local ou proxy comprado

## Instalação

Windows:

    setup.cmd
    farm.cmd

Linux/VPS:

    ./farm.sh

## Egresso

Toda execução precisa de egresso vivo. O `preflight` reprova a execução se houver menos egressos que o mínimo.

Formatos aceitos em `pools/proxies.txt`:

    http://127.0.0.1:18080
    http://127.0.0.1:18081
    host:porta:usuario:senha

Ver scripts em `proxy/`:

- `phone-up.ps1` — celular em 4G como egresso (precisa de root)
- `phone-up-noroot.ps1` — mesma função, sem root
- `pc-proxy.mjs` — proxy local na 18081, usando a conexão do PC
- `preflight.ps1` — testa cada proxy e aborta se faltar egresso
- `run.ps1` — sobe egressos, roda o preflight e inicia o farm

Execução completa:

    .\proxy\run.ps1 -Target 3

## Uso

CLI:

    node src/core/farm.mjs --target 50
    node src/core/farm.mjs

Menu interativo:

    1. Proxy:           ON
    2. Arquivo proxy:   pools/proxies.txt
    3. Workers:         3
    4. Provedor inbox:  auto
    5. Híbrido:         ON
    6. Saída keys:      keys.txt
    7. Saída accounts:  accounts.jsonl
    8. Target:          0 (infinito até parar)
    9. START
    S. Stop

O `target` conta as chaves já existentes no arquivo de saída — para gerar 3 novas com 12 já salvas, use `--target 15`.

## Manutenção

    node src/stock.mjs            # popula pools/proxies.txt com listas públicas
    node src/stock.mjs 100        # até 100 proxies vivos
    node src/recheck.mjs          # relogin nas contas, reativa free models, checa cota
    node src/import-9router.mjs   # importa keys.txt como conexões no 9router

## Saída

- `keys.txt` — uma `thk_live_...` por linha, acrescentando
- `accounts.jsonl` — e-mail, senha, chave, proxy e flag de híbrido
- `logs/farm.log` e `logs/worker-N.log` — log completo por execução

`keys.txt` é versionado. Se o repositório virar público, as chaves ficam expostas.

## Estrutura

    src/
    ├── config.mjs
    ├── events.mjs
    ├── tui.mjs
    ├── core/
    │   ├── farm.mjs
    │   ├── worker.mjs
    │   └── provision.mjs
    ├── inbox/
    ├── tokenharbor/
    └── utils/
    proxy/
    pools/

## Limitações conhecidas

- Proxy gratuito de lista pública morre rápido; IP residencial sustenta volume
- O TokenHarbor bloqueia o IP após 5 a 10 contas, com cooldown de cerca de 1 hora
- Desafio anti-bot (Turnstile) não é resolvido automaticamente, apenas aguardado
- Domínios de e-mail descartável são progressivamente bloqueados
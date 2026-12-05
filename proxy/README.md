# Proxy / egresso

Toda execução do farm precisa de egresso vivo. Sem isso, o worker falha em loop.

## Ordem de preferência

1. Celular em 4G (IP móvel) — `phone-up.ps1`
2. PC local (IP da casa) — `pc-proxy.mjs`
3. Proxy comprado — colar em `pools/proxies.txt`

## Formatos aceitos em pools/proxies.txt

    http://127.0.0.1:18080
    http://127.0.0.1:18081
    host:porta:usuario:senha

## Celular

Termux aberto, Wi-Fi desligada, dados ativos.

    pkg install tinyproxy
    tinyproxy -c /data/data/com.termux/files/usr/etc/tinyproxy/tinyproxy.conf

Depois, no PC:

    .\proxy\phone-up.ps1

## PC

    node proxy\pc-proxy.mjs

## Verificar antes de rodar

    .\proxy\preflight.ps1

Sai com código 1 se houver menos de 2 egressos distintos e vivos.

## Rodar tudo

    .\proxy\run.ps1 -Target 3
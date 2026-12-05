import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

const opencodeJsonPath = 'C:/Users/Administrador/.config/opencode/opencode.json';
const opencodeJsoncPath = 'C:/Users/Administrador/.config/opencode/opencode.jsonc';
const draftsDbPath = 'C:/Users/Administrador/AppData/Roaming/ai.opencode.desktop/drafts.sqlite';

console.log('[1/4] Atualizando opencode.json e opencode.jsonc com nomes claros para busca...');

const config = JSON.parse(fs.readFileSync(opencodeJsonPath, 'utf8'));

// Format Harbortokens model names
if (config.provider && config.provider.harbortokens && config.provider.harbortokens.models) {
  for (const [id, m] of Object.entries(config.provider.harbortokens.models)) {
    let cleanName = m.name.replace(/\[Harbor\]/gi, '').replace(/^harbortokens\s*-\s*/gi, '').trim();
    m.name = `harbortokens - ${cleanName}`;
  }
}

// Format OpenCode free model names
if (config.provider && config.provider.opencode && config.provider.opencode.models) {
  for (const [id, m] of Object.entries(config.provider.opencode.models)) {
    if (id.includes('free') || (m.name && m.name.toLowerCase().includes('free'))) {
      let cleanName = m.name.replace(/\[OC\]/gi, '').replace(/^opencode\s*-\s*/gi, '').trim();
      m.name = `opencode - ${cleanName}`;
    }
  }
}

fs.writeFileSync(opencodeJsonPath, JSON.stringify(config, null, 2), 'utf8');
fs.writeFileSync(opencodeJsoncPath, JSON.stringify(config, null, 2), 'utf8');
console.log('✓ opencode.json e opencode.jsonc salvos com sucesso.');

console.log('[2/4] Atualizando banco de dados drafts.sqlite do OpenCode Desktop...');

const db = new DatabaseSync(draftsDbPath);

// 1. Atualizar state: model
const modelRow = db.prepare("SELECT value FROM state WHERE key = 'model'").get();
if (modelRow) {
  const modelState = JSON.parse(modelRow.value);
  
  // Filtrar chaves antigas de tokenharbor
  modelState.user = (modelState.user || []).filter(u => u.providerID !== 'tokenharbor');
  
  // Adicionar todos os modelos do harbortokens com show
  const harborModels = Object.keys(config.provider?.harbortokens?.models || {});
  for (const mid of harborModels) {
    const existing = modelState.user.find(u => u.providerID === 'harbortokens' && u.modelID === mid);
    if (existing) {
      existing.visibility = 'show';
    } else {
      modelState.user.unshift({
        providerID: 'harbortokens',
        modelID: mid,
        visibility: 'show'
      });
    }
  }

  // Adicionar modelos free do opencode com show
  const opencodeModels = Object.keys(config.provider?.opencode?.models || {});
  for (const mid of opencodeModels) {
    const existing = modelState.user.find(u => u.providerID === 'opencode' && u.modelID === mid);
    if (existing) {
      existing.visibility = 'show';
    } else {
      modelState.user.push({
        providerID: 'opencode',
        modelID: mid,
        visibility: 'show'
      });
    }
  }

  // Configurar recentes para colocar harbortokens e opencode free no topo
  modelState.recent = [
    { providerID: 'harbortokens', modelID: 'deepseek-v4.1-flash:free' },
    { providerID: 'harbortokens', modelID: 'mimo-v2.6-flash:free' },
    { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free' },
    { providerID: 'harbortokens', modelID: 'deepseek-v4.1-flash' },
    ...(modelState.recent || []).filter(r => r.providerID !== 'tokenharbor' && r.providerID !== 'harbortokens')
  ];

  if (!modelState.variant) modelState.variant = {};
  modelState.variant['harbortokens/deepseek-v4.1-flash:free'] = 'default';
  modelState.variant['harbortokens/mimo-v2.6-flash:free'] = 'default';
  modelState.variant['opencode/deepseek-v4.1-flash-free'] = 'high';

  db.prepare("UPDATE state SET value = ? WHERE key = 'model'").run(JSON.stringify(modelState));
  console.log(`✓ state['model'] atualizado com ${harborModels.length} modelos de harbortokens e ${opencodeModels.length} modelos de opencode.`);
}

// 2. Atualizar state: settings-v2.models.providers
const provRow = db.prepare("SELECT value FROM state WHERE key = 'settings-v2.models.providers'").get();
if (provRow) {
  const provState = JSON.parse(provRow.value);
  if (!provState.collapsed) provState.collapsed = {};
  delete provState.collapsed.tokenharbor;
  provState.collapsed.harbortokens = false;
  provState.collapsed.opencode = false;
  db.prepare("UPDATE state SET value = ? WHERE key = 'settings-v2.models.providers'").run(JSON.stringify(provState));
  console.log('✓ state[\'settings-v2.models.providers\'] descolapsado para harbortokens e opencode.');
}

// 3. Atualizar qualquer workspace:model-selection ou drafts que apontavam para tokenharbor
const modelSelections = db.prepare("SELECT name, key, value FROM state WHERE key = 'workspace:model-selection'").all();
for (const row of modelSelections) {
  let valStr = row.value.replace(/\"providerID\":\s*\"tokenharbor\"/g, '"providerID":"harbortokens"');
  db.prepare("UPDATE state SET value = ? WHERE name = ? AND key = ?").run(valStr, row.name, row.key);
}
console.log(`✓ Atualizados ${modelSelections.length} registros de workspace:model-selection.`);

// 4. Atualizar documents de sessões abertas
const docRows = db.prepare("SELECT key, value FROM document WHERE value LIKE '%tokenharbor%'").all();
for (const doc of docRows) {
  let updated = doc.value.replace(/tokenharbor/g, 'harbortokens');
  db.prepare("UPDATE document SET value = ? WHERE key = ?").run(updated, doc.key);
}
console.log(`✓ Atualizados ${docRows.length} documentos no banco de drafts.`);

db.close();
console.log('[3/4] Banco de dados drafts.sqlite sincronizado com sucesso.');

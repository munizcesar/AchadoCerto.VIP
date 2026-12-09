/**
 * connector-registry.js — Registro e Execução Isolada de Conectores de Afiliados
 * AchadoCerto.VIP — Etapa 4B.17
 *
 * Responsabilidade:
 *  - Manter registro de conectores aderentes ao contrato comum.
 *  - Executar buscas por palavra-chave de forma isolada por conector:
 *    se um conector falhar ou ficar indisponível, os demais continuam operando.
 *  - Não misturar identificadores, credenciais ou regras entre marketplaces.
 */

import { assertConnectorInterface } from './connector-contract.js';
import { shopeeConnector } from './shopee-connector.js';

/**
 * Cria um registro de conectores isolado (útil também para testes unitários).
 * @param {Array<object>} [initialConnectors]
 */
export function createConnectorRegistry(initialConnectors = []) {
  const connectors = new Map();

  const register = (connector) => {
    assertConnectorInterface(connector);
    const key = connector.marketplace.toLowerCase();
    connectors.set(key, connector);
    return connector;
  };

  for (const c of initialConnectors) {
    register(c);
  }

  const get = (marketplace) => connectors.get(String(marketplace || '').toLowerCase()) || null;
  const list = () => Array.from(connectors.values());

  return { register, get, list };
}

/**
 * Registro padrão com os conectores operacionais ativos desta etapa.
 * Novos marketplaces (Amazon, Mercado Livre, Magalu) podem ser registrados
 * aqui no futuro sem alterar o núcleo editorial.
 */
export const defaultConnectorRegistry = createConnectorRegistry([shopeeConnector]);

/**
 * Executa busca por palavras-chave nos conectores solicitados com isolamento de falhas.
 *
 * @param {object} params
 * @param {string[]} params.keywords
 * @param {Array<object>} [params.connectors] - Lista explícita de conectores (default: registry padrão)
 * @param {Record<string, object>} [params.perConnectorOptions] - Opções por marketplace (ex.: { shopee: { fetchFn, env } })
 * @param {number} [params.limitPerKeyword]
 */
export async function discoverAcrossConnectors({
  keywords = [],
  connectors = defaultConnectorRegistry.list(),
  perConnectorOptions = {},
  limitPerKeyword = 10,
} = {}) {
  const cleanKeywords = Array.from(
    new Set(
      (Array.isArray(keywords) ? keywords : [keywords])
        .map(k => (typeof k === 'string' ? k.trim() : ''))
        .filter(Boolean)
    )
  );

  const validConnectors = [];
  const connectorErrors = [];

  for (const connector of connectors) {
    try {
      assertConnectorInterface(connector);
      validConnectors.push(connector);
    } catch (err) {
      connectorErrors.push({
        marketplace: connector?.marketplace || 'unknown',
        keyword: null,
        error: err.message,
      });
    }
  }

  const allCandidates = [];
  const rejectedRecords = [];
  const queriesExecuted = [];

  for (const connector of validConnectors) {
    const connectorOpts = perConnectorOptions[connector.marketplace] || {};

    for (const keyword of cleanKeywords) {
      try {
        const result = await connector.searchByKeyword(
          { keyword, limit: limitPerKeyword },
          connectorOpts
        );

        queriesExecuted.push({
          marketplace: connector.marketplace,
          keyword,
          ok: Boolean(result?.ok),
          returnedCount: Array.isArray(result?.candidates) ? result.candidates.length : 0,
          rejectedCount: Array.isArray(result?.rejectedRecords) ? result.rejectedRecords.length : 0,
          queriedAt: result?.queriedAt || new Date().toISOString(),
        });

        if (!result?.ok) {
          connectorErrors.push({
            marketplace: connector.marketplace,
            keyword,
            error: result?.error || 'Conector retornou erro sem detalhes',
          });
          continue;
        }

        if (Array.isArray(result.candidates)) {
          for (const candidate of result.candidates) {
            allCandidates.push({ ...candidate, matchedKeyword: keyword });
          }
        }
        if (Array.isArray(result.rejectedRecords)) {
          for (const rej of result.rejectedRecords) {
            rejectedRecords.push({
              marketplace: connector.marketplace,
              keyword,
              ...rej,
            });
          }
        }
      } catch (err) {
        // Isolamento estrito: exceção em um conector nunca interrompe os demais
        connectorErrors.push({
          marketplace: connector.marketplace,
          keyword,
          error: err.message || 'Exceção inesperada no conector',
        });
      }
    }
  }

  return {
    keywords: cleanKeywords,
    connectorsQueried: validConnectors.map(c => c.marketplace),
    queriesExecuted,
    candidates: allCandidates,
    rejectedRecords,
    connectorErrors,
  };
}

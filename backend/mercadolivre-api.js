const axios = require('axios');
const urlGuard = require('./url-guard');
const {
  MERCADO_LIVRE_DOMAINS,
  UrlSecurityError,
  UrlUpstreamError,
  isShortenedMercadoLivreUrl,
  validateUrlSyntax
} = urlGuard;

const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_CACHE_ENTRIES = 200;

class MercadoLivreAPI {
  constructor(apiKey, apiHost, options = {}) {
    this.apiKey = apiKey;
    this.apiHost = apiHost;
    this.baseURL = 'https://mercado-libre7.p.rapidapi.com';
    this.cache = new Map();
    this.cacheTtlMs = Number.isFinite(options.cacheTtlMs) && options.cacheTtlMs > 0
      ? options.cacheTtlMs
      : DEFAULT_CACHE_TTL_MS;
    this.maxCacheEntries = Number.isInteger(options.maxCacheEntries) && options.maxCacheEntries > 0
      ? options.maxCacheEntries
      : DEFAULT_MAX_CACHE_ENTRIES;
  }

  getCacheEntry(key) {
    if (!this.cache.has(key)) return undefined;
    const cached = this.cache.get(key);
    if (Date.now() - cached.timestamp >= this.cacheTtlMs) {
      this.cache.delete(key);
      return undefined;
    }
    // Renovar recência no Map (LRU)
    this.cache.delete(key);
    this.cache.set(key, cached);
    return cached.data;
  }

  setCacheEntry(key, data) {
    const now = Date.now();
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }

    if (this.cache.size >= this.maxCacheEntries) {
      for (const [entryKey, entryVal] of this.cache.entries()) {
        if (now - entryVal.timestamp >= this.cacheTtlMs) {
          this.cache.delete(entryKey);
        }
      }
      while (this.cache.size >= this.maxCacheEntries) {
        const lruKey = this.cache.keys().next().value;
        if (lruKey === undefined) break;
        this.cache.delete(lruKey);
      }
    }

    this.cache.set(key, {
      data,
      timestamp: now
    });
  }

  // Configuração dos headers da API
  getHeaders() {
    return {
      'x-rapidapi-key': this.apiKey,
      'x-rapidapi-host': this.apiHost,
      'Content-Type': 'application/json'
    };
  }

  // Buscar dados de um produto pelo URL
  async buscarProduto(urlProduto) {
    try {
      const parsed = validateUrlSyntax(urlProduto, {
        allowedDomains: MERCADO_LIVRE_DOMAINS
      });

      // Resolver URL curta se necessário
      const urlResolvida = await this.resolverUrlCurta(parsed.href);
      
      // Verifica cache
      const cachedData = this.getCacheEntry(urlResolvida);
      if (cachedData !== undefined) {
        console.log('📦 Retornando do cache:', urlResolvida);
        return cachedData;
      }

      console.log('🔍 Buscando produto na API externa');

      const response = await axios.get(`${this.baseURL}/listing_data`, {
        params: {
          url: urlResolvida
        },
        headers: this.getHeaders(),
        timeout: 10000,
        maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024
      });

      // Cacheia resposta respeitando teto máximo (LRU + TTL)
      this.setCacheEntry(urlResolvida, response.data);

      return response.data;
    } catch (error) {
      if (error instanceof UrlSecurityError || error instanceof UrlUpstreamError) {
        throw error;
      }
      console.error('❌ Erro ao buscar produto:', error.message);
      throw new Error(`Erro ao buscar produto: ${error.message}`);
    }
  }

  // Resolver URLs curtas do Mercado Livre com validação SSRF por salto
  async resolverUrlCurta(url) {
    const parsed = validateUrlSyntax(url, {
      allowedDomains: MERCADO_LIVRE_DOMAINS
    });

    if (!isShortenedMercadoLivreUrl(parsed)) {
      return parsed.href;
    }

    const result = await urlGuard.safeExpandUrl(parsed.href, {
      allowedDomains: MERCADO_LIVRE_DOMAINS,
      maxRedirects: 3,
      timeoutMs: 5000,
      maxResponseBytes: 64 * 1024
    });

    if (result.statusCode >= 400) {
      throw new UrlUpstreamError(
        'Não foi possível resolver a URL curta no servidor de destino.',
        'UPSTREAM_HTTP_ERROR',
        502
      );
    }

    if (result.expanded) {
      console.log('✓ URL curta resolvida com segurança');
    }
    return result.finalUrl;
  }

  // Buscar avaliações de um produto
  async buscarAvaliacoes(urlProduto) {
    try {
      const parsed = validateUrlSyntax(urlProduto, {
        allowedDomains: MERCADO_LIVRE_DOMAINS
      });

      const response = await axios.get(`${this.baseURL}/reviews_for_listing`, {
        params: {
          url: parsed.href
        },
        headers: this.getHeaders(),
        timeout: 10000,
        maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024
      });

      return response.data;
    } catch (error) {
      if (error instanceof UrlSecurityError || error instanceof UrlUpstreamError) {
        throw error;
      }
      console.error('❌ Erro ao buscar avaliações:', error.message);
      throw new Error(`Erro ao buscar avaliações: ${error.message}`);
    }
  }

  // Buscar produtos por termo de busca
  async buscarPorTermo(termo) {
    try {
      console.log('🔎 Buscando termo:', termo);

      const response = await axios.get(`${this.baseURL}/listings_for_search`, {
        params: {
          query: termo,
          limit: 10
        },
        headers: this.getHeaders(),
        timeout: 10000,
        maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024
      });

      return response.data;
    } catch (error) {
      console.error('❌ Erro na busca:', error.message);
      throw new Error(`Erro na busca: ${error.message}`);
    }
  }

  // Buscar produtos por categoria
  async buscarPorCategoria(categoriaId) {
    try {
      console.log('📂 Buscando categoria:', categoriaId);

      const response = await axios.get(`${this.baseURL}/listings_for_category`, {
        params: {
          category_id: categoriaId,
          limit: 10
        },
        headers: this.getHeaders(),
        timeout: 10000,
        maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024
      });

      return response.data;
    } catch (error) {
      console.error('❌ Erro ao buscar categoria:', error.message);
      throw new Error(`Erro ao buscar categoria: ${error.message}`);
    }
  }

  // Formatar dados do produto para o site
  formatarProduto(dados) {
    if (!dados) return null;

    return {
      titulo: dados.title || 'Sem título',
      preco: dados.price || 0,
      precoOriginal: dados.original_price || dados.price || 0,
      desconto: this.calcularDesconto(dados.price, dados.original_price),
      imagem: dados.picture || dados.thumbnail || '',
      url: dados.permalink || '',
      avaliacao: dados.rating || 0,
      vendidos: dados.sold_quantity || 0,
      vendedor: dados.seller_nickname || 'Vendedor não informado',
      condicao: dados.condition || 'novo',
      estoque: dados.available_quantity || 0,
      descricao: dados.short_description || '',
      dataColeta: new Date().toISOString()
    };
  }

  // Calcular percentual de desconto
  calcularDesconto(preco, precoOriginal) {
    if (!precoOriginal || precoOriginal <= 0) return 0;
    const desconto = ((precoOriginal - preco) / precoOriginal) * 100;
    return Math.round(desconto);
  }

  // Limpar cache
  limparCache() {
    this.cache.clear();
    console.log('🧹 Cache limpo');
  }
}

module.exports = MercadoLivreAPI;

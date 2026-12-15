import { defineConfig } from 'astro/config';

/**
 * Garante que apenas o EditorialHero emita <h1> na página final do artigo,
 * evitando H1 duplicado mesmo em artigos legados com `# H1` no Markdown.
 */
function rehypeDemoteMarkdownH1() {
  return (tree) => {
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'element' && node.tagName === 'h1') {
        node.tagName = 'h2';
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) visit(child);
      }
    };
    visit(tree);
  };
}

export default defineConfig({
  site: 'https://achadocerto.vip',
  markdown: {
    rehypePlugins: [rehypeDemoteMarkdownH1],
  },
  build: {
    assets: '_assets'
  }
});

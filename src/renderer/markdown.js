// Model replies as Markdown (ADR 0024). `marked` only parses; the page is built here from its tokens with
// createElement and text nodes, so HTML in a reply shows as text. Nothing is fetched and no link is live:
// a reply can be steered by a file or page the agent read, so addresses are shown in full instead.
(() => {
  const ENTITIES = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&nbsp;': '\u00a0' };
  const plain = (s) => s.replace(/&(?:lt|gt|amp|quot|#39|nbsp);/g, (m) => ENTITIES[m]);
  const isBreak = (t) => /^<br\s*\/?>\s*$/i.test(t.raw);

  function node(tag, tokens, cls) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (tokens) e.append(...tokens.flatMap(build));
    return e;
  }
  function withText(tag, text) { const e = document.createElement(tag); e.textContent = text; return e; }
  function withUrl(t) {
    const label = node('span', t.tokens ?? []);
    if (!label.textContent) label.textContent = t.text;
    const same = label.textContent === t.href || `mailto:${label.textContent}` === t.href;
    return same || !t.href ? [label] : [label, ` (${t.href})`];
  }

  function list(t) {
    const e = node(t.ordered ? 'ol' : 'ul');
    if (t.ordered && t.start !== 1) e.start = t.start;
    for (const item of t.items) {
      const li = node('li', item.tokens.filter((k) => k.type !== 'checkbox'));
      if (item.task) li.prepend(item.checked ? '☑ ' : '☐ ');
      e.append(li);
    }
    return e;
  }

  function table(t) {
    const row = (cells, tag) => {
      const tr = node('tr');
      cells.forEach((cell, i) => { const td = node(tag, cell.tokens); if (t.align[i]) td.style.textAlign = t.align[i]; tr.append(td); });
      return tr;
    };
    const e = node('table');
    e.append(row(t.header, 'th'), ...t.rows.map((r) => row(r, 'td')));
    const box = node('div', null, 'table-box');
    box.append(e);
    return box;
  }

  function build(t) {
    switch (t.type) {
      case 'space': case 'def': return [];
      case 'heading': return [node(`h${t.depth}`, t.tokens)];
      case 'paragraph': return [node('p', t.tokens)];
      case 'blockquote': return [node('blockquote', t.tokens)];
      case 'list': return [list(t)];
      case 'table': return [table(t)];
      case 'hr': return [node('hr')];
      case 'code': { const e = node('pre'); e.append(withText('code', t.text)); return [e]; }
      case 'codespan': return [withText('code', t.text)];
      case 'strong': case 'em': case 'del': return [node(t.type, t.tokens)];
      case 'br': return [node('br')];
      case 'link': case 'image': return withUrl(t);
      // Markdown turns \\server\share into \server\share: keep both, this is mostly used on Windows.
      case 'escape': return [t.raw === '\\\\' ? t.raw : t.text];
      case 'html': return [isBreak(t) ? node('br') : t.raw];
      case 'text': return t.tokens ? t.tokens.flatMap(build) : [plain(t.text)];
      default: return [t.raw ?? ''];
    }
  }

  window.renderMarkdown = (target, source) => {
    try {
      target.replaceChildren(...marked.lexer(source, { gfm: true, breaks: true }).flatMap(build));
      target.classList.add('md');
    } catch { // never lose a reply to a parser fault
      target.classList.remove('md');
      target.textContent = source;
    }
  };
})();

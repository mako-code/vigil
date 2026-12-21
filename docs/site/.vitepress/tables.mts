import type { MarkdownRenderer } from 'vitepress';

// Keep native table semantics when narrow screens stack the cells of each row.
export function responsiveTables(md: MarkdownRenderer) {
  // VitePress otherwise discards the table's attributes and adds a tab stop for horizontal scrolling.
  delete md.renderer.rules.table_open;
  md.core.ruler.after('inline', 'vigil-table-labels', ({ tokens }) => {
    const labels: string[] = [];
    let column = 0;
    for (const [i, token] of tokens.entries()) {
      switch (token.type) {
        case 'table_open':
          labels.length = 0;
          token.attrSet('role', 'table');
          break;
        case 'thead_open':
        case 'tbody_open':
          token.attrSet('role', 'rowgroup');
          break;
        case 'tr_open':
          column = 0;
          token.attrSet('role', 'row');
          break;
        case 'th_open':
          token.attrSet('role', 'columnheader');
          token.attrSet('scope', 'col');
          labels.push(
            tokens[i + 1]?.children
              ?.map((t) => t.content)
              .join('')
              .trim() ?? '',
          );
          break;
        case 'td_open': {
          token.attrSet('role', 'cell');
          const label = labels[column++];
          if (column > 1 && label) token.attrSet('data-label', label);
          break;
        }
      }
    }
  });
}

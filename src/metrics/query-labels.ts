/** Extract only SQL identifiers; never use parameter values or literal contents. */
export function extractQueryLabels(query: string): { operation: string; model: string } {
  const tokens: { text: string; quoted: boolean; depth: number }[] = [];
  const pattern = /--[^\r\n]*|\/\*|\$[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*\$|\$\$|E'(?:\\.|''|[^'\\])*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_$\u0080-\uFFFF]*|[().;'"]/gi;
  let depth = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(query))) {
    const text = match[0];
    // Failed queries may contain unterminated literals/identifiers. Stop rather
    // than treating their contents as SQL identifiers.
    if (text === "'" || text === '"') break;
    if (text === '/*') {
      let nesting = 1;
      const comments = /\/\*|\*\//g;
      comments.lastIndex = pattern.lastIndex;
      let part: RegExpExecArray | null;
      while (nesting && (part = comments.exec(query))) {
        nesting += part[0] === '/*' ? 1 : -1;
      }
      pattern.lastIndex = nesting ? query.length : comments.lastIndex;
      continue;
    }
    if (text.startsWith('--')) continue;
    if (text.startsWith('$')) {
      const end = query.indexOf(text, pattern.lastIndex);
      pattern.lastIndex = end < 0 ? query.length : end + text.length;
      continue;
    }
    if (text.startsWith("'") || /^E'/i.test(text)) continue;
    if (text === '(') {
      depth++;
      continue;
    }
    if (text === ')') {
      depth--;
      continue;
    }
    if (text === ';') break;
    tokens.push({
      text: text.startsWith('"') ? text.slice(1, -1).replace(/""/g, '"') : text,
      quoted: text.startsWith('"'),
      depth,
    });
  }
  const first = tokens[0];
  const command = first?.text.toUpperCase() === 'WITH' && !first.quoted
    ? tokens.findIndex(t => t.depth === 0 && !t.quoted && /^(SELECT|INSERT|UPDATE|DELETE)$/i.test(t.text)) : 0;
  const token = tokens[command];
  const operation = token && !token.quoted && /^(SELECT|INSERT|UPDATE|DELETE)$/i.test(token.text)
    ? token.text.toLowerCase() : 'other';
  if (operation === 'other') return { operation, model: 'unknown' };
  const keyword = operation === 'insert' ? 'INTO' : operation === 'update' ? 'UPDATE' : 'FROM';
  const tableIndex = tokens.findIndex((t, i) => i >= command && t.depth === 0 && !t.quoted && t.text.toUpperCase() === keyword);
  if (tableIndex < 0) return { operation, model: 'unknown' };
  let index = tableIndex + 1;
  if (tokens[index]?.text.toUpperCase() === 'ONLY' && !tokens[index]?.quoted) index++;
  let table = tokens[index];
  while (tokens[index + 1]?.text === '.') {
    index += 2;
    table = tokens[index];
  }
  return { operation, model: table && table.depth === 0 && table.text !== '.' ? table.text : 'unknown' };
}

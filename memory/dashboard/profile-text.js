// Reads the career profile (Markdown) for the Profile page, and builds its edits.
// Every line remembers its place, so a change replaces that line and nothing else.
const cellsOf = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));
const rowOf = (cells) => `| ${cells.map((c) => c.replaceAll('|', '\\|')).join(' | ')} |`;
const oneLine = (value) => value.trim().replace(/\s*\n\s*/g, ' ');

// Sections by "## " heading. Anything before the first one is in a section without a title.
export function readProfile(text) {
  const sections = [{ title: '', blocks: [] }];
  text.split('\n').forEach((line, at) => {
    const section = sections.at(-1);
    const last = section.blocks.at(-1);
    const joins = (kind) => last?.kind === kind && last.end === at - 1;
    if (!line.trim() || /^# /.test(line)) return;
    if (/^## /.test(line)) { sections.push({ title: line.slice(3).trim(), blocks: [] }); return; }
    const bullet = line.match(/^(\s*[-*] )(.*)$/);
    if (bullet) {
      if (!joins('list')) section.blocks.push({ kind: 'list', items: [] });
      const list = section.blocks.at(-1);
      list.items.push({ at, mark: bullet[1], text: bullet[2] });
      list.end = at;
    } else if (/^\s*\|/.test(line)) {
      if (!joins('table')) section.blocks.push({ kind: 'table', head: cellsOf(line), rows: [], end: at });
      else {
        if (!/^[\s|:-]+$/.test(line)) last.rows.push({ at, cells: cellsOf(line) });
        last.end = at;
      }
    } else section.blocks.push({ kind: 'text', at, mark: '', text: line, end: at });
  });
  return sections;
}

// The new line, written the way the old one was.
export const writeLine = (item, values) => (item.cells ? rowOf(values.map(oneLine)) : item.mark + oneLine(values[0]));

// The line breaks around the line are part of the search. That way a line that
// changed in the meantime is refused, even if it still starts with the same words.
function editAt(text, at, lines) {
  const all = text.split('\n');
  const around = (middle) => `${at > 0 ? '\n' : ''}${middle}${at < all.length - 1 ? '\n' : ''}`;
  return { find: around(all[at]), replace: around(lines(all[at])) };
}
export const replaceLine = (text, at, line) => editAt(text, at, () => line);
export const addLine = (text, at, line) => editAt(text, at, (now) => `${now}\n${line}`);

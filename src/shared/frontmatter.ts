export interface FrontmatterSplit {
  bom: string;
  frontmatter: string | null;
  body: string;
  eol: '\n' | '\r\n';
}

const FRONTMATTER_RE = /^(\uFEFF)?(---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$))([\s\S]*)$/;
const EMPTY_FRONTMATTER_RE = /^(\uFEFF)?(---[ \t]*\r?\n---[ \t]*(?:\r?\n|$))([\s\S]*)$/;

/**
 * Losslessly splits leading YAML frontmatter from Markdown body.
 * Never reformats or alters frontmatter keys, comments, or trailing newline style.
 */
export function splitFrontmatter(raw: string): FrontmatterSplit {
  const eol: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n';

  const emptyMatch = EMPTY_FRONTMATTER_RE.exec(raw);
  if (emptyMatch) {
    return {
      bom: emptyMatch[1] ?? '',
      frontmatter: extractInnerYaml(emptyMatch[2]),
      body: emptyMatch[3],
      eol,
    };
  }

  const match = FRONTMATTER_RE.exec(raw);
  if (!match) {
    return {
      bom: raw.startsWith('\uFEFF') ? '\uFEFF' : '',
      frontmatter: null,
      body: raw.startsWith('\uFEFF') ? raw.slice(1) : raw,
      eol,
    };
  }

  return {
    bom: match[1] ?? '',
    frontmatter: extractInnerYaml(match[2]),
    body: match[3],
    eol,
  };
}

function extractInnerYaml(block: string): string {
  const normalized = block.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  // lines[0] is opening '---'
  // Find closing '---'
  const closeIdx = lines.findIndex((line, idx) => idx > 0 && /^---[ \t]*$/.test(line));
  if (closeIdx === -1) return normalized;
  return lines.slice(1, closeIdx).join('\n');
}

/**
 * Reassembles YAML frontmatter and body losslessly.
 */
export function joinFrontmatter(
  frontmatter: string | null,
  body: string,
  eol: '\n' | '\r\n' = '\n',
  bom = ''
): string {
  const normalizedBody =
    eol === '\r\n' ? body.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n') : body.replace(/\r\n/g, '\n');
  if (frontmatter === null) {
    return `${bom}${normalizedBody}`;
  }
  const cleanYaml = frontmatter.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  const fmBlock =
    cleanYaml.length > 0 ? `---${eol}${cleanYaml.replace(/\n/g, eol)}${eol}---` : `---${eol}---`;
  if (!normalizedBody) {
    return `${bom}${fmBlock}${eol}`;
  }
  return `${bom}${fmBlock}${eol}${normalizedBody}`;
}

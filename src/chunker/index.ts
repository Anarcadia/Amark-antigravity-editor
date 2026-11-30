import fs from 'node:fs';
import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

type BlockKind = 'heading' | 'thematicBreak' | 'html' | 'code' | 'table' | 'flow';

interface MarkdownBlock {
  kind: BlockKind;
  md: string;
  words: number;
}

interface MarkdownChunk {
  blocks: MarkdownBlock[];
  words: number;
}

export interface ChunkMarkdownResult {
  source: string;
  total_words: number;
  chunks: number;
  output_dir: string;
  frontmatter: boolean;
  words_per_chunk: number[];
}

export interface ChunkContentResult {
  frontmatter: string;
  chunks: string[];
  totalWords: number;
  wordsPerChunk: number[];
}

interface ChunkCliOptions {
  file: string;
  maxWords: number;
  outputDir: string;
}

const astParser = unified().use(remarkParse).use(remarkGfm);

export function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function trimBoundaryBlankLines(text: string): string {
  return text.replace(/^\n+/, '').replace(/\n+$/, '');
}

/**
 * Counts translation word/character units across CJK (Han, Kana, Hangul) and Latin/numeric tokens.
 */
export function countTranslationUnits(text: string): number {
  const cleaned = text.replace(/[#*`[\]()>|_~-]/g, ' ');
  const cjk = cleaned.match(
    /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g
  );
  const latin = cleaned.match(/[a-zA-Z0-9]+/g);
  return (cjk?.length ?? 0) + (latin?.length ?? 0);
}

export function extractFrontmatter(content: string): { frontmatter: string; body: string } {
  const lines = content.split('\n');
  if (lines[0].trimEnd() !== '---') {
    return { frontmatter: '', body: content };
  }

  for (let index = 1; index < lines.length; index += 1) {
    const trimmedEnd = lines[index].trimEnd();
    if (trimmedEnd === '---' || trimmedEnd === '...') {
      return {
        frontmatter: lines.slice(0, index + 1).join('\n'),
        body: lines.slice(index + 1).join('\n').replace(/^\n+/, ''),
      };
    }
  }

  return { frontmatter: '', body: content };
}

function astTypeToBlockKind(type: string): BlockKind {
  if (type === 'heading') return 'heading';
  if (type === 'thematicBreak') return 'thematicBreak';
  if (type === 'html') return 'html';
  if (type === 'code') return 'code';
  if (type === 'table') return 'table';
  return 'flow';
}

function makeBlock(kind: BlockKind, md: string): MarkdownBlock {
  const trimmed = trimBoundaryBlankLines(md);
  return {
    kind,
    md: trimmed,
    words: countTranslationUnits(trimmed),
  };
}

function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  if (!content.trim()) return [];
  const tree = astParser.parse(content) as {
    children?: Array<{
      type: string;
      position?: {
        start?: { offset?: number; line?: number };
        end?: { offset?: number; line?: number };
      };
    }>;
  };

  const blocks: MarkdownBlock[] = [];
  const lines = content.split('\n');

  for (const child of tree.children ?? []) {
    const startOffset = child.position?.start?.offset;
    const endOffset = child.position?.end?.offset;
    let rawSlice = '';
    if (typeof startOffset === 'number' && typeof endOffset === 'number') {
      rawSlice = content.slice(startOffset, endOffset);
    } else if (child.position?.start?.line && child.position?.end?.line) {
      rawSlice = lines
        .slice(child.position.start.line - 1, child.position.end.line)
        .join('\n');
    }
    const md = trimBoundaryBlankLines(rawSlice);
    if (!md) continue;
    blocks.push(makeBlock(astTypeToBlockKind(child.type), md));
  }

  if (blocks.length === 0) {
    const fallback = trimBoundaryBlankLines(content);
    if (fallback) blocks.push(makeBlock('flow', fallback));
  }

  return blocks;
}

function splitIntoSections(blocks: MarkdownBlock[]): MarkdownBlock[][] {
  const sections: MarkdownBlock[][] = [];
  let current: MarkdownBlock[] = [];

  for (const block of blocks) {
    if (block.kind === 'heading' && current.length > 0) {
      sections.push(current);
      current = [block];
      continue;
    }
    current.push(block);
  }

  if (current.length > 0) {
    sections.push(current);
  }
  return sections;
}

function splitOversizedBlock(block: MarkdownBlock, maxWordsPerChunk: number): MarkdownBlock[] {
  if (block.words <= maxWordsPerChunk) return [block];

  // Never tear apart headings, thematic breaks, HTML blocks, fenced code blocks, or Markdown tables
  if (
    block.kind === 'heading' ||
    block.kind === 'thematicBreak' ||
    block.kind === 'html' ||
    block.kind === 'code' ||
    block.kind === 'table'
  ) {
    return [block];
  }

  const lines = block.md.split('\n');
  if (lines.length <= 1) return [block];

  const splitBlocks: MarkdownBlock[] = [];
  let buffer: string[] = [];
  let bufferWords = 0;
  let activeFence: { char: '`' | '~'; len: number } | null = null;

  for (const line of lines) {
    const strippedContainerPrefix = line.replace(/^(?:[ \t]*>[ \t]?)+/, '');
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(strippedContainerPrefix);
    const wasInsideFence = activeFence !== null;

    if (fenceMatch) {
      const marker = fenceMatch[1];
      const char = marker[0] as '`' | '~';
      if (!activeFence) {
        activeFence = { char, len: marker.length };
      } else if (
        activeFence.char === char &&
        marker.length >= activeFence.len &&
        /^[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(strippedContainerPrefix)
      ) {
        activeFence = null;
      }
    }

    const lineWords = countTranslationUnits(line);
    // Never split across lines inside an open nested code fence (`P2-8`)!
    if (!wasInsideFence && bufferWords + lineWords > maxWordsPerChunk && buffer.length > 0) {
      splitBlocks.push(makeBlock(block.kind, buffer.join('\n')));
      buffer = [line];
      bufferWords = lineWords;
      continue;
    }
    buffer.push(line);
    bufferWords += lineWords;
  }

  if (buffer.length > 0) {
    splitBlocks.push(makeBlock(block.kind, buffer.join('\n')));
  }
  return splitBlocks;
}

function buildChunks(blocks: MarkdownBlock[], maxWordsPerChunk: number): MarkdownChunk[] {
  const sections = splitIntoSections(blocks);
  const normalizedBlocks: MarkdownBlock[] = [];

  for (const section of sections) {
    const sectionWords = section.reduce((sum, b) => sum + b.words, 0);
    if (sectionWords <= maxWordsPerChunk) {
      normalizedBlocks.push(makeBlock('flow', section.map((b) => b.md).join('\n\n')));
      continue;
    }
    for (const block of section) {
      normalizedBlocks.push(...splitOversizedBlock(block, maxWordsPerChunk));
    }
  }

  const chunks: MarkdownChunk[] = [];
  let currentBlocks: MarkdownBlock[] = [];
  let currentWords = 0;

  for (const block of normalizedBlocks) {
    if (currentWords + block.words > maxWordsPerChunk && currentBlocks.length > 0) {
      chunks.push({ blocks: currentBlocks, words: currentWords });
      currentBlocks = [block];
      currentWords = block.words;
      continue;
    }
    currentBlocks.push(block);
    currentWords += block.words;
  }

  if (currentBlocks.length > 0) {
    chunks.push({ blocks: currentBlocks, words: currentWords });
  }
  return chunks;
}

/**
 * Pure in-memory Markdown chunker (preserves YAML frontmatter, headings, code fences, and tables).
 */
export function chunkMarkdownContent(raw: string, maxWordsPerChunk = 5000): ChunkContentResult {
  const normalized = normalizeNewlines(raw);
  const { frontmatter, body } = extractFrontmatter(normalized);
  const blocks = parseMarkdownBlocks(body);
  const built = buildChunks(blocks, Math.max(1, maxWordsPerChunk));
  const chunks = built.map((c) => c.blocks.map((b) => b.md).join('\n\n'));
  const wordsPerChunk = built.map((c) => c.words);
  const totalWords = wordsPerChunk.reduce((acc, w) => acc + w, 0);

  return {
    frontmatter,
    chunks,
    totalWords,
    wordsPerChunk,
  };
}

export function chunkMarkdownFile(
  filePath: string,
  maxWordsPerChunk = 5000,
  outputDir?: string
): ChunkMarkdownResult {
  const resolvedSource = path.resolve(filePath);
  const raw = fs.readFileSync(resolvedSource, 'utf8');
  const res = chunkMarkdownContent(raw, maxWordsPerChunk);

  const baseDir = outputDir
    ? path.resolve(outputDir)
    : path.join(
        path.dirname(resolvedSource),
        '.amark-translate-runs',
        path.basename(resolvedSource, path.extname(resolvedSource))
      );
  const chunksDir = path.join(baseDir, 'chunks');
  fs.mkdirSync(chunksDir, { recursive: true });

  if (res.frontmatter) {
    fs.writeFileSync(path.join(chunksDir, 'frontmatter.md'), `${res.frontmatter}\n`, 'utf8');
  }

  const padWidth = Math.max(2, String(res.chunks.length).length);
  for (let i = 0; i < res.chunks.length; i += 1) {
    const name = `chunk-${String(i + 1).padStart(padWidth, '0')}.md`;
    fs.writeFileSync(path.join(chunksDir, name), `${res.chunks[i]}\n`, 'utf8');
  }

  return {
    source: resolvedSource,
    total_words: res.totalWords,
    chunks: res.chunks.length,
    output_dir: chunksDir,
    frontmatter: Boolean(res.frontmatter),
    words_per_chunk: res.wordsPerChunk,
  };
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseCliArgs(args: string[]): ChunkCliOptions | { help: true } | { error: string } {
  const normalizedArgs = args[0] === 'chunk' ? args.slice(1) : args;
  let file = '';
  let maxWords = 5000;
  let outputDir = '';

  for (let i = 0; i < normalizedArgs.length; i += 1) {
    const arg = normalizedArgs[i];
    if (arg === '-h' || arg === '--help') return { help: true };

    if (arg === '--max-words') {
      const value = normalizedArgs[i + 1];
      if (!value) return { error: 'Missing value for --max-words' };
      maxWords = parsePositiveInt(value, 0);
      if (maxWords <= 0) return { error: `Invalid --max-words value: ${value}` };
      i += 1;
      continue;
    }

    if (arg === '--output-dir') {
      const value = normalizedArgs[i + 1];
      if (!value) return { error: 'Missing value for --output-dir' };
      outputDir = value;
      i += 1;
      continue;
    }

    if (arg.startsWith('-')) {
      return { error: `Unknown option: ${arg}` };
    }

    if (!file) {
      file = arg;
      continue;
    }
    return { error: `Unexpected positional argument: ${arg}` };
  }

  if (!file) return { error: 'Missing input file' };
  return { file, maxWords, outputDir };
}

export function runChunkCli(args: string[]): number {
  const parsed = parseCliArgs(args);
  if ('help' in parsed) {
    process.stdout.write(
      'Usage: node bin/chunk.mjs <file> [--max-words 5000] [--output-dir <run-dir>]\n'
    );
    return 0;
  }
  if ('error' in parsed) {
    process.stderr.write(`Error: ${parsed.error}\n`);
    return 1;
  }

  try {
    const result = chunkMarkdownFile(parsed.file, parsed.maxWords, parsed.outputDir || undefined);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

const isDirectCli =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /(?:^|[\\/])chunk(?:\.(?:mjs|js|ts))?$/i.test(process.argv[1]);

if (isDirectCli) {
  process.exit(runChunkCli(process.argv.slice(2)));
}

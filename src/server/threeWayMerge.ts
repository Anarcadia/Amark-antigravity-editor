import DiffMatchPatch from 'diff-match-patch';

export interface LineHunk {
  baseStart: number;
  baseEnd: number;
  replacement: string[];
  side: 'ours' | 'theirs';
}

export type ThreeWayMergeResult =
  | { ok: true; merged: string; hadBothChanges: boolean }
  | { ok: false; reason: string };

const dmp = new DiffMatchPatch();

function splitLinesPreserveTrailing(lfText: string): string[] {
  if (lfText === '') return [];
  return lfText.split('\n');
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function computeLineHunks(
  baseText: string,
  targetText: string,
  side: 'ours' | 'theirs'
): LineHunk[] {
  // Perform exact line-mode diff via diff-match-patch's linesToChars encoding
  const encoded = (
    dmp as unknown as {
      diff_linesToChars_: (a: string, b: string) => {
        chars1: string;
        chars2: string;
        lineArray: string[];
      };
    }
  ).diff_linesToChars_(baseText, targetText);

  const diffs = dmp.diff_main(encoded.chars1, encoded.chars2, false);
  (
    dmp as unknown as {
      diff_charsToLines_: (diffs: Array<[number, string]>, lineArray: string[]) => void;
    }
  ).diff_charsToLines_(diffs, encoded.lineArray);

  const hunks: LineHunk[] = [];
  let baseCursor = 0;
  let i = 0;

  const countLines = (chunk: string): string[] => {
    if (!chunk) return [];
    // Each line token in diff_linesToChars_ ends with `\n` except possibly the very last EOF chunk without `\n`
    const parts = chunk.endsWith('\n') ? chunk.slice(0, -1).split('\n') : chunk.split('\n');
    return parts;
  };

  while (i < diffs.length) {
    const [op, text] = diffs[i];
    if (op === 0) {
      baseCursor += countLines(text).length;
      i += 1;
      continue;
    }

    let delLinesCount = 0;
    const insLines: string[] = [];
    while (i < diffs.length && diffs[i][0] !== 0) {
      const [subOp, subText] = diffs[i];
      const lines = countLines(subText);
      if (subOp === -1) {
        delLinesCount += lines.length;
      } else if (subOp === 1) {
        insLines.push(...lines);
      }
      i += 1;
    }

    hunks.push({
      baseStart: baseCursor,
      baseEnd: baseCursor + delLinesCount,
      replacement: insLines,
      side,
    });
    baseCursor += delLinesCount;
  }

  return hunks;
}

function hunksConflict(a: LineHunk, b: LineHunk): boolean {
  // Identical hunk at exact same range is cleanly idempotent, not a conflict
  if (
    a.baseStart === b.baseStart &&
    a.baseEnd === b.baseEnd &&
    arraysEqual(a.replacement, b.replacement)
  ) {
    return false;
  }

  const aIsInsert = a.baseStart === a.baseEnd;
  const bIsInsert = b.baseStart === b.baseEnd;

  if (aIsInsert && bIsInsert) {
    return a.baseStart === b.baseStart;
  }
  if (aIsInsert) {
    return a.baseStart >= b.baseStart && a.baseStart <= b.baseEnd;
  }
  if (bIsInsert) {
    return b.baseStart >= a.baseStart && b.baseStart <= a.baseEnd;
  }

  // Both modify/delete non-empty line ranges [baseStart, baseEnd)
  return Math.max(a.baseStart, b.baseStart) < Math.min(a.baseEnd, b.baseEnd);
}

/**
 * Strict, non-fuzzy line-level 3-way merge (`base` -> `ours` + `theirs`).
 * Never guesses with fuzzy character thresholds: disjoint paragraph/line edits merge cleanly;
 * overlapping edits on the same line range deterministically report `{ ok: false }`.
 */
export function mergeThreeWay(
  baseRaw: string,
  oursRaw: string,
  theirsRaw: string
): ThreeWayMergeResult {
  const base = baseRaw.replace(/\r\n/g, '\n');
  const ours = oursRaw.replace(/\r\n/g, '\n');
  const theirs = theirsRaw.replace(/\r\n/g, '\n');

  if (ours === theirs) {
    return { ok: true, merged: ours, hadBothChanges: false };
  }
  if (ours === base) {
    return { ok: true, merged: theirs, hadBothChanges: false };
  }
  if (theirs === base) {
    return { ok: true, merged: ours, hadBothChanges: false };
  }

  const baseTrailingNl = base.endsWith('\n');
  const oursTrailingNl = ours.endsWith('\n');
  const theirsTrailingNl = theirs.endsWith('\n');

  // Normalize trailing `\n` for line-tokenization so EOF newline differences don't create false conflicts
  const normBase = base === '' ? '' : baseTrailingNl ? base : `${base}\n`;
  const normOurs = ours === '' ? '' : oursTrailingNl ? ours : `${ours}\n`;
  const normTheirs = theirs === '' ? '' : theirsTrailingNl ? theirs : `${theirs}\n`;

  const oursHunks = computeLineHunks(normBase, normOurs, 'ours');
  const theirsHunks = computeLineHunks(normBase, normTheirs, 'theirs');

  for (const oh of oursHunks) {
    for (const th of theirsHunks) {
      if (hunksConflict(oh, th)) {
        return {
          ok: false,
          reason: `第 ${oh.baseStart + 1} 行附近同时存在本地修改与外部/提案修改，已拦截自动覆盖以保护原稿`,
        };
      }
    }
  }

  // Deduplicate identical hunks and sort by baseStart
  const combined: LineHunk[] = [...oursHunks];
  for (const th of theirsHunks) {
    const dup = combined.some(
      (oh) =>
        oh.baseStart === th.baseStart &&
        oh.baseEnd === th.baseEnd &&
        arraysEqual(oh.replacement, th.replacement)
    );
    if (!dup) {
      combined.push(th);
    }
  }
  combined.sort((a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd);

  const baseLines = normBase === '' ? [] : normBase.slice(0, -1).split('\n');
  const outLines: string[] = [];
  let cursor = 0;

  for (const hunk of combined) {
    if (hunk.baseStart > cursor) {
      outLines.push(...baseLines.slice(cursor, hunk.baseStart));
    }
    outLines.push(...hunk.replacement);
    cursor = hunk.baseEnd;
  }
  if (cursor < baseLines.length) {
    outLines.push(...baseLines.slice(cursor));
  }

  const wantTrailingNl =
    oursTrailingNl !== baseTrailingNl ? oursTrailingNl : theirsTrailingNl;
  const joined = outLines.join('\n');
  const merged = joined.length === 0 ? '' : wantTrailingNl ? `${joined}\n` : joined;

  return { ok: true, merged, hadBothChanges: true };
}

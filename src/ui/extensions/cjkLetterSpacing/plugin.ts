/**
 * CJK Letter Spacing Plugin
 *
 * Purpose: Applies letter-spacing to CJK character runs using ProseMirror decorations,
 * improving readability of Chinese/Japanese/Korean text without modifying the document.
 *
 * Key decisions:
 *   - Display-only: uses inline decorations (CSS class) rather than document mutations
 *   - Performance: when disabled (cjkLetterSpacing === "0"), no regex scanning or
 *     decoration creation occurs — completely zero-cost
 *   - Performance: on doc change, uses incremental updates (scan only changed ranges
 *     via transaction step maps) instead of full-document rescan
 *   - A changed range widens to the TEXTBLOCKS at its ends, never further: a CJK
 *     run lies inside one text node, and a text node inside one textblock. The
 *     range used to widen to the parent of its start, which for a change between
 *     blocks is the whole document — Tiptap's trailing-node insertion after a
 *     final code block rescanned every load a second time (#1565).
 *   - A step that replaces the whole document (a load) rebuilds with one scan
 *     instead of mapping, finding, removing and re-adding everything.
 *   - Tracks enabled state in plugin state to detect setting toggles and rebuild decorations
 *   - Covers CJK Unified Ideographs, Extension A, Compatibility, Hiragana, Katakana,
 *     Hangul Syllables, and Bopomofo ranges
 *
 * @coordinates-with services/assembly/cjkLetterSpacingSetting.ts — the host's `isEnabled`, read from appearance.cjkLetterSpacing
 * Enablement is INJECTED via the `isEnabled` option — the plugin reaches no
 * store, so it can ship standalone (ADR-015).
 *
 * @module plugins/cjkLetterSpacing/plugin
 */

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import "./cjk-letter-spacing.css";

/** Configuration options for the CJK letter spacing extension. */
export interface CJKLetterSpacingOptions {
  /**
   * CSS class applied to CJK text runs
   * @default "cjk-spacing"
   */
  className: string;
  /**
   * Whether spacing is on, asked fresh each time.
   *
   * INJECTED rather than read from the app's stores. A plugin that reaches
   * into the app's Zustand singletons cannot ship as a standalone extension,
   * which is the binding constraint on ADR-015 — so the plugin states what it
   * needs and the host, which owns the store, answers.
   *
   * A predicate, not a boolean: the plugin re-asks on every transaction to
   * notice the setting changing under it, which a value captured at
   * construction could not.
   *
   * @default () => true
   */
  isEnabled: () => boolean;
  /**
   * Above this ProseMirror document size (`doc.content.size`), skip creating tens of thousands
   * of per-run `<span class="cjk-spacing">` inline decorations (which fragment paragraph text
   * nodes and slow native browser selection hit-testing/painting on novel-length files) and fall
   * back to a zero-DOM-overhead container CSS class on `.ProseMirror` when CJK text is present.
   * @default 32000
   */
  maxInlineDecorationDocSize: number;
}

// CJK Unicode ranges:
// - CJK Unified Ideographs: U+4E00-U+9FFF
// - CJK Unified Ideographs Extension A: U+3400-U+4DBF
// - CJK Compatibility Ideographs: U+F900-U+FAFF
// - Hiragana: U+3040-U+309F
// - Katakana: U+30A0-U+30FF
// - Hangul Syllables: U+AC00-U+D7AF
// - Bopomofo: U+3100-U+312F
const CJK_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af\u3100-\u312f]+/g;

const pluginKey = new PluginKey<PluginState>("cjkLetterSpacing");

/**
 * Create decorations for CJK text runs in a document.
 * Returns empty DecorationSet if feature is disabled.
 */
function createCJKDecorations(doc: PMNode, className: string): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node: PMNode, pos: number) => {
    if (!node.isText || !node.text) return;

    CJK_REGEX.lastIndex = 0; // Reset regex state
    let match;
    while ((match = CJK_REGEX.exec(node.text)) !== null) {
      const from = pos + match.index;
      const to = from + match[0].length;
      decorations.push(
        Decoration.inline(from, to, { class: className })
      );
    }
  });

  return DecorationSet.create(doc, decorations);
}

/**
 * Scan a document range for CJK text runs and return decorations.
 * Used for incremental updates — only scans nodes overlapping [from, to].
 */
function scanRangeForCJK(
  doc: PMNode,
  from: number,
  to: number,
  className: string,
): Decoration[] {
  const decorations: Decoration[] = [];
  doc.nodesBetween(from, to, (node: PMNode, pos: number) => {
    if (!node.isText || !node.text) return;
    CJK_REGEX.lastIndex = 0;
    let match;
    while ((match = CJK_REGEX.exec(node.text)) !== null) {
      const decoFrom = pos + match.index;
      const decoTo = decoFrom + match[0].length;
      decorations.push(Decoration.inline(decoFrom, decoTo, { class: className }));
    }
  });
  return decorations;
}

/** `[from, to]` widened to the textblocks it starts and ends in, if any. */
function textblockRange(doc: PMNode, from: number, to: number): [number, number] {
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  return [$from.parent.isTextblock ? $from.start() : from, $to.parent.isTextblock ? $to.end() : to];
}

/** Every range a transaction changed, in the final document, widened to textblocks. */
function changedRanges(tr: Transaction): Array<[number, number]> {
  const size = tr.doc.content.size;
  const ranges: Array<[number, number]> = [];
  tr.steps.forEach((_step, i) => {
    const map = tr.mapping.maps[i];
    map.forEach((_oldStart: number, _oldEnd: number, newStart: number, newEnd: number) => {
      // `newStart`/`newEnd` live in the document AFTER STEP i, not the final
      // one — map them through the REMAINING steps before resolving. A
      // multi-step shrinking transaction (a mark input rule deleting its
      // `**` markers) otherwise yields positions past the final doc's end,
      // and resolve() throws mid-typing. The old Math.min on newEnd alone
      // was a symptom-patch of this on one operand.
      const rest = tr.mapping.slice(i + 1);
      const start = Math.min(rest.map(newStart, -1), size);
      const end = Math.min(rest.map(newEnd, 1), size);
      ranges.push(textblockRange(tr.doc, Math.min(start, end), end));
    });
  });
  return ranges;
}

/**
 * Apply incremental decoration updates for a transaction.
 * Maps old decorations through the change, removes stale ones in changed
 * ranges, then re-scans only those ranges.
 */
function applyIncrementalUpdate(
  tr: Transaction,
  oldDecorations: DecorationSet,
  className: string,
): DecorationSet {
  const ranges = changedRanges(tr);
  const size = tr.doc.content.size;
  if (ranges.some(([from, to]) => from <= 0 && to >= size)) return createCJKDecorations(tr.doc, className);

  let decorations = oldDecorations.map(tr.mapping, tr.doc);
  for (const [rangeFrom, rangeTo] of ranges) {
    // Remove old decorations in the changed range
    const stale = decorations.find(rangeFrom, rangeTo);
    if (stale.length > 0) {
      decorations = decorations.remove(stale);
    }

    // Re-scan the changed range
    const newDecos = scanRangeForCJK(tr.doc, rangeFrom, rangeTo, className);
    if (newDecos.length > 0) {
      decorations = decorations.add(tr.doc, newDecos);
    }
  }

  return decorations;
}

const CJK_SINGLE_CHAR_REGEX =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af\u3100-\u312f]/;

function hasSignificantCjkSample(doc: PMNode): boolean {
  const sampleEnd = Math.min(2400, doc.content.size);
  if (sampleEnd <= 0) return false;
  const sample = doc.textBetween(0, sampleEnd, ' ');
  let nonWs = 0;
  let cjk = 0;
  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i];
    if (ch <= ' ') continue;
    nonWs += 1;
    if (CJK_SINGLE_CHAR_REGEX.test(ch)) cjk += 1;
  }
  return cjk >= 4 && nonWs > 0 && cjk / nonWs >= 0.12;
}

/** Plugin state includes decorations and the enabled state at creation time */
interface PluginState {
  decorations: DecorationSet;
  wasEnabled: boolean;
  docFallbackActive: boolean;
}

/** Tiptap extension that adds letter-spacing decorations to CJK text runs. */
export const CJKLetterSpacing = Extension.create<CJKLetterSpacingOptions>({
  name: "cjkLetterSpacing",

  addOptions() {
    return {
      className: "cjk-spacing",
      // On unless the host says otherwise — a standalone consumer that does
      // not care about the setting gets working behaviour, not a dead plugin.
      isEnabled: () => true,
      maxInlineDecorationDocSize: 32_000,
    };
  },

  addProseMirrorPlugins() {
    const { className, isEnabled, maxInlineDecorationDocSize } = this.options;

    return [
      new Plugin({
        key: pluginKey,
        state: {
          init(_, { doc }): PluginState {
            const enabled = isEnabled();
            if (!enabled) {
              return {
                decorations: DecorationSet.empty,
                wasEnabled: false,
                docFallbackActive: false,
              };
            }
            if (doc.content.size > maxInlineDecorationDocSize) {
              return {
                decorations: DecorationSet.empty,
                wasEnabled: true,
                docFallbackActive: hasSignificantCjkSample(doc),
              };
            }
            return {
              decorations: createCJKDecorations(doc, className),
              wasEnabled: true,
              docFallbackActive: false,
            };
          },
          apply(tr, oldState: PluginState): PluginState {
            const nowEnabled = isEnabled();
            const { wasEnabled, decorations: oldDecorations, docFallbackActive } = oldState;

            // Setting toggled off → clear decorations & fallback class
            if (!nowEnabled) {
              if (!wasEnabled && !docFallbackActive && oldDecorations === DecorationSet.empty) {
                return oldState;
              }
              return {
                decorations: DecorationSet.empty,
                wasEnabled: false,
                docFallbackActive: false,
              };
            }

            // Large document fast path: 0 inline `<span>` decorations, O(1) selection transactions
            if (tr.doc.content.size > maxInlineDecorationDocSize) {
              if (!tr.docChanged && wasEnabled && oldDecorations === DecorationSet.empty) {
                return oldState;
              }
              return {
                decorations: DecorationSet.empty,
                wasEnabled: true,
                docFallbackActive: hasSignificantCjkSample(tr.doc),
              };
            }

            // Setting toggled on or shrunk below threshold → recalculate inline decorations
            if (!wasEnabled || docFallbackActive) {
              return {
                decorations: createCJKDecorations(tr.doc, className),
                wasEnabled: true,
                docFallbackActive: false,
              };
            }

            // No doc change — just remap existing decorations
            if (!tr.docChanged) {
              return {
                decorations: oldDecorations.map(tr.mapping, tr.doc),
                wasEnabled: true,
                docFallbackActive: false,
              };
            }

            // Doc changed — incremental update (scan only changed ranges)
            return {
              decorations: applyIncrementalUpdate(tr, oldDecorations, className),
              wasEnabled: true,
              docFallbackActive: false,
            };
          },
        },
        props: {
          attributes(state): Record<string, string> {
            return pluginKey.getState(state)?.docFallbackActive
              ? { class: "cjk-spacing-doc-fallback" }
              : {};
          },
          decorations(state) {
            return pluginKey.getState(state)?.decorations;
          },
        },
      }),
    ];
  },
});

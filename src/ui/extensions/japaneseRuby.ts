import { Node } from '@tiptap/core';

export interface RubySegment {
  base: string;
  rt: string;
  rpOpen?: string;
  rpClose?: string;
}

/**
 * Parse a `<ruby>` DOM element into safe structured segments (`base` + `rt` + optional `rp`),
 * rejecting any script/attribute injection while supporting both standard `<ruby>漢字<rt>かんじ</rt></ruby>`
 * and fallback-parenthesized `<ruby>漢字<rp>（</rp><rt>かんじ</rt><rp>）</rp></ruby>` or multi-kanji pairs.
 */
export function parseSafeRubyDom(el: Element): RubySegment[] {
  const segments: RubySegment[] = [];
  let curBase = '';
  let curRpOpen = '';

  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3) {
      curBase += child.nodeValue ?? '';
    } else if (child.nodeType === 1) {
      const tag = (child as Element).tagName.toUpperCase();
      const text = child.textContent ?? '';
      if (tag === 'RB') {
        curBase += text;
      } else if (tag === 'RP') {
        if (segments.length > 0 && !curBase && !segments[segments.length - 1].rpClose) {
          segments[segments.length - 1].rpClose = text;
        } else {
          curRpOpen = text;
        }
      } else if (tag === 'RT') {
        segments.push({
          base: curBase,
          rt: text,
          ...(curRpOpen ? { rpOpen: curRpOpen } : {}),
        });
        curBase = '';
        curRpOpen = '';
      }
    }
  }

  if (curBase) {
    segments.push({ base: curBase, rt: '' });
  }
  return segments;
}

/**
 * Lossless inline `<ruby>` Furigana node for TipTap WYSIWYG mode.
 */
export const JapaneseRuby = Node.create({
  name: 'japaneseRuby',
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      segments: {
        default: [] as RubySegment[],
        parseHTML: (element: HTMLElement) => {
          const encoded = element.getAttribute('data-ruby-segments');
          if (encoded) {
            try {
              const parsed = JSON.parse(encoded);
              if (Array.isArray(parsed)) return parsed;
            } catch {
              // Fall back to DOM walk
            }
          }
          return parseSafeRubyDom(element);
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: 'ruby' }];
  },

  renderHTML({ node }) {
    const segments: RubySegment[] = Array.isArray(node.attrs.segments) ? node.attrs.segments : [];
    const children: unknown[] = [];
    for (const seg of segments) {
      if (seg.base) children.push(seg.base);
      if (seg.rt) {
        if (seg.rpOpen) children.push(['rp', {}, seg.rpOpen]);
        children.push(['rt', {}, seg.rt]);
        if (seg.rpClose) children.push(['rp', {}, seg.rpClose]);
      }
    }
    return [
      'ruby',
      {
        class: 'vmark-ja-ruby',
        'data-ruby-segments': JSON.stringify(segments),
      },
      ...children,
    ];
  },
});

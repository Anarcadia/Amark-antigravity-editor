import { Node, mergeAttributes, wrappingInputRule } from '@tiptap/core';

export type CanonicalCalloutCategory =
  | 'note'
  | 'abstract'
  | 'info'
  | 'todo'
  | 'tip'
  | 'success'
  | 'question'
  | 'warning'
  | 'failure'
  | 'danger'
  | 'bug'
  | 'example'
  | 'quote';

const CALLOUT_ALIAS_MAP: Readonly<Record<string, CanonicalCalloutCategory>> = {
  note: 'note',
  abstract: 'abstract',
  summary: 'abstract',
  tldr: 'abstract',
  info: 'info',
  todo: 'todo',
  tip: 'tip',
  hint: 'tip',
  important: 'tip',
  success: 'success',
  check: 'success',
  done: 'success',
  question: 'question',
  help: 'question',
  faq: 'question',
  warning: 'warning',
  caution: 'warning',
  attention: 'warning',
  failure: 'failure',
  fail: 'failure',
  missing: 'failure',
  danger: 'danger',
  error: 'danger',
  bug: 'bug',
  example: 'example',
  quote: 'quote',
  cite: 'quote',
};

const CALLOUT_SVG_ICONS: Readonly<Record<CanonicalCalloutCategory, string>> = {
  note: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  abstract:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 12h6"/><path d="M9 16h6"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  todo: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>',
  tip: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>',
  success:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  question:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
  warning:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  failure:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>',
  danger:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
  bug: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/></svg>',
  example:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/></svg>',
  quote:
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/></svg>',
};

const CHEVRON_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';

export function resolveCalloutCategory(rawType: string): CanonicalCalloutCategory {
  const key = String(rawType || '')
    .trim()
    .toLowerCase();
  return CALLOUT_ALIAS_MAP[key] ?? 'note';
}

export function formatDefaultCalloutTitle(rawType: string): string {
  const clean = String(rawType || 'Note').trim();
  if (!clean) return 'Note';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Strip lightweight Markdown markers only for visual display of the header title,
 * while `node.attrs.calloutTitle` retains 100% original raw Markdown on serialization.
 */
function stripTitleDisplayMarkdown(rawTitle: string): string {
  return rawTitle
    .replace(/!\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

export const ObsidianCalloutBlockquote = Node.create({
  name: 'blockquote',
  content: 'block+',
  group: 'block',
  defining: true,

  addAttributes() {
    return {
      calloutType: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-callout') || null,
        renderHTML: (attrs) => (attrs.calloutType ? { 'data-callout': String(attrs.calloutType) } : {}),
      },
      calloutFold: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-callout-fold') ?? '',
        renderHTML: (attrs) =>
          attrs.calloutType ? { 'data-callout-fold': String(attrs.calloutFold ?? '') } : {},
      },
      calloutTitle: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-callout-title') ?? '',
        renderHTML: (attrs) =>
          attrs.calloutType ? { 'data-callout-title': String(attrs.calloutTitle ?? '') } : {},
      },
      calloutSep: {
        default: 'newline',
        parseHTML: (el) => el.getAttribute('data-callout-sep') ?? 'newline',
        renderHTML: (attrs) =>
          attrs.calloutType ? { 'data-callout-sep': String(attrs.calloutSep ?? 'newline') } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: 'blockquote' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['blockquote', mergeAttributes(HTMLAttributes), 0];
  },

  addInputRules() {
    return [
      wrappingInputRule({
        find: /^\s*>\s$/,
        type: this.type,
      }),
    ];
  },

  addNodeView() {
    return ({ node }) => {
      if (!node.attrs.calloutType) {
        const blockquote = document.createElement('blockquote');
        return {
          dom: blockquote,
          contentDOM: blockquote,
          update: (updated) => updated.type === node.type && !updated.attrs.calloutType,
        };
      }

      let currentNode = node;
      let isCollapsed = currentNode.attrs.calloutFold === '-';

      const dom = document.createElement('blockquote');
      const header = document.createElement('div');
      header.className = 'vmark-callout-header';
      header.contentEditable = 'false';

      const iconWrap = document.createElement('span');
      iconWrap.className = 'vmark-callout-icon';

      const titleEl = document.createElement('span');
      titleEl.className = 'vmark-callout-title';

      const foldBtn = document.createElement('button');
      foldBtn.type = 'button';
      foldBtn.className = 'vmark-callout-fold-btn';
      foldBtn.innerHTML = CHEVRON_SVG;
      foldBtn.addEventListener('mousedown', (e) => e.preventDefault());
      foldBtn.addEventListener('click', () => {
        const foldAttr = String(currentNode.attrs.calloutFold ?? '');
        if (foldAttr !== '+' && foldAttr !== '-') return;
        isCollapsed = !isCollapsed;
        dom.dataset.collapsed = isCollapsed ? 'true' : 'false';
        foldBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      });

      header.appendChild(iconWrap);
      header.appendChild(titleEl);
      header.appendChild(foldBtn);

      const contentDOM = document.createElement('div');
      contentDOM.className = 'vmark-callout-body';

      dom.appendChild(header);
      dom.appendChild(contentDOM);

      const syncCalloutVisuals = () => {
        const rawType = String(currentNode.attrs.calloutType || 'note');
        const category = resolveCalloutCategory(rawType);
        const foldAttr = String(currentNode.attrs.calloutFold ?? '');
        const rawTitle = String(currentNode.attrs.calloutTitle ?? '');
        const sep = String(currentNode.attrs.calloutSep ?? 'newline');
        const isFoldable = foldAttr === '+' || foldAttr === '-';

        dom.className = `vmark-callout is-callout-${category}`;
        dom.dataset.callout = rawType;
        dom.dataset.calloutCategory = category;
        dom.dataset.collapsed = isFoldable && isCollapsed ? 'true' : 'false';
        dom.dataset.emptyBody = sep === 'empty' ? 'true' : 'false';

        iconWrap.innerHTML = CALLOUT_SVG_ICONS[category];
        const cleanTitle = stripTitleDisplayMarkdown(rawTitle);
        titleEl.textContent = cleanTitle || formatDefaultCalloutTitle(rawType);

        if (isFoldable) {
          foldBtn.style.display = 'inline-flex';
          foldBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
          header.style.cursor = 'pointer';
          header.onclick = (ev) => {
            if (ev.target === foldBtn || foldBtn.contains(ev.target as globalThis.Node)) return;
            isCollapsed = !isCollapsed;
            dom.dataset.collapsed = isCollapsed ? 'true' : 'false';
            foldBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
          };
        } else {
          foldBtn.style.display = 'none';
          header.style.cursor = 'default';
          header.onclick = null;
        }
      };

      syncCalloutVisuals();

      return {
        dom,
        contentDOM,
        update: (updated) => {
          if (updated.type !== currentNode.type || !updated.attrs.calloutType) {
            return false;
          }
          const prevFold = currentNode.attrs.calloutFold;
          currentNode = updated;
          if (updated.attrs.calloutFold !== prevFold) {
            isCollapsed = updated.attrs.calloutFold === '-';
          }
          syncCalloutVisuals();
          return true;
        },
      };
    };
  },
});

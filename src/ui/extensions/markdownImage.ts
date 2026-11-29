import { Node, mergeAttributes } from '@tiptap/core';

/**
 * Lightweight inline Markdown Image node (`![alt](src "title")`) for TipTap WYSIWYG,
 * ensuring images in Markdown drafts are rendered and round-tripped losslessly.
 */
export const MarkdownImage = Node.create({
  name: 'image',
  inline: true,
  group: 'inline',
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: {
        default: null,
      },
      alt: {
        default: '',
      },
      title: {
        default: null,
      },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes({ class: 'vmark-inline-img' }, HTMLAttributes)];
  },
});

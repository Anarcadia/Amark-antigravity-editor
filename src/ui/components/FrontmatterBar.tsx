import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useI18n } from '../i18n.js';

interface FrontmatterBarProps {
  frontmatter: string | null;
  onChange: (nextFrontmatter: string) => void;
}

export const FrontmatterBar: React.FC<FrontmatterBarProps> = React.memo(({ frontmatter, onChange }) => {
  const { m, fmt } = useI18n();
  const [expanded, setExpanded] = useState(false);

  if (frontmatter === null) {
    return null;
  }

  const lineCount = frontmatter ? frontmatter.split('\n').length : 0;

  return (
    <div className="vmark-fm-bar">
      <div
        className="vmark-fm-header"
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') setExpanded((v) => !v);
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>{fmt(m.frontmatter.protectedTitle, { count: lineCount })}</span>
        </span>
        <span>{expanded ? m.frontmatter.collapse : m.frontmatter.expand}</span>
      </div>
      {expanded && (
        <textarea
          className="vmark-fm-textarea"
          spellCheck={false}
          value={frontmatter}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
});

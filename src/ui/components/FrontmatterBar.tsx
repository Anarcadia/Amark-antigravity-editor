import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

interface FrontmatterBarProps {
  frontmatter: string | null;
  onChange: (nextFrontmatter: string) => void;
}

export const FrontmatterBar: React.FC<FrontmatterBarProps> = ({ frontmatter, onChange }) => {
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
          <span>YAML Frontmatter 原文保护区（{lineCount} 行）</span>
        </span>
        <span>{expanded ? '收起' : '展开编辑'}</span>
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
};

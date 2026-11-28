import React, { useMemo } from 'react';
import DiffMatchPatch from 'diff-match-patch';
import { Check, X } from 'lucide-react';
import type { ReviewProposal } from '../../shared/protocol.js';

interface ReviewBannerProps {
  currentContent: string;
  proposal: ReviewProposal;
  onAccept: () => void;
  onReject: () => void;
}

export const ReviewBanner: React.FC<ReviewBannerProps> = ({
  currentContent,
  proposal,
  onAccept,
  onReject,
}) => {
  const diffs = useMemo(() => {
    const dmp = new DiffMatchPatch();
    const rawDiffs = dmp.diff_main(currentContent, proposal.proposedContent);
    dmp.diff_cleanupSemantic(rawDiffs);
    return rawDiffs;
  }, [currentContent, proposal.proposedContent]);

  return (
    <div className="vmark-review-banner">
      <div className="vmark-review-head">
        <div className="vmark-review-title">
          🤖 Agent 改稿审阅：{proposal.summary}（基线 {proposal.baseRevision}）
        </div>
        <div className="vmark-toolbar-group">
          <button type="button" className="vmark-btn vmark-btn-primary" onClick={onAccept}>
            <Check size={13} />
            <span>采纳并保存</span>
          </button>
          <button type="button" className="vmark-btn" onClick={onReject}>
            <X size={13} />
            <span>退回原稿</span>
          </button>
        </div>
      </div>
      <div className="vmark-diff-box" aria-label="AI 改稿差异对比">
        {diffs.map(([op, text], idx) => {
          if (op === 1) {
            return (
              <ins key={idx} className="vmark-diff-ins">
                {text}
              </ins>
            );
          }
          if (op === -1) {
            return (
              <del key={idx} className="vmark-diff-del">
                {text}
              </del>
            );
          }
          return <span key={idx}>{text}</span>;
        })}
      </div>
    </div>
  );
};

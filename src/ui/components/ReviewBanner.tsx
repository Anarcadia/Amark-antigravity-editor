import React, { useMemo } from 'react';
import DiffMatchPatch from 'diff-match-patch';
import { Check, X } from 'lucide-react';
import type { ReviewProposal } from '../../shared/protocol.js';
import { useI18n } from '../i18n.js';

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
  const { m, fmt } = useI18n();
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
          {fmt(m.review.bannerTitle, {
            summary: proposal.summary,
            revision: proposal.baseRevision,
          })}
        </div>
        <div className="vmark-toolbar-group">
          <button type="button" className="vmark-btn vmark-btn-primary" onClick={onAccept}>
            <Check size={13} />
            <span>{m.review.acceptBtn}</span>
          </button>
          <button type="button" className="vmark-btn" onClick={onReject}>
            <X size={13} />
            <span>{m.review.rejectBtn}</span>
          </button>
        </div>
      </div>
      <div className="vmark-diff-box" aria-label={m.review.diffAriaLabel}>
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

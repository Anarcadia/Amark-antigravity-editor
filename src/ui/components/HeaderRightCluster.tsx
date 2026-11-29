import React, { useEffect, useRef, useState } from 'react';
import { Link2, Loader2, Settings, Wifi } from 'lucide-react';
import type { TransportKind } from '../../shared/protocol.js';
import { useI18n } from '../i18n.js';

interface HeaderRightClusterProps {
  transportKind: TransportKind;
  settingsOpen: boolean;
  hasUpdate?: boolean;
  latestVersion?: string | null;
  onToggleSettings: () => void;
}

const TONE_CLASS: Record<TransportKind, string> = {
  ws: 'is-ws',
  connecting: 'is-connecting',
  rpc: 'is-rpc',
};

export const HeaderRightCluster: React.FC<HeaderRightClusterProps> = ({
  transportKind,
  settingsOpen,
  hasUpdate = false,
  latestVersion = null,
  onToggleSettings,
}) => {
  const { m, fmt } = useI18n();
  const [tipVisible, setTipVisible] = useState(false);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const handleMouseEnter = () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => {
      setTipVisible(true);
    }, 360);
  };

  const handleMouseLeave = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setTipVisible(false);
  };

  const info = m.sync[transportKind];
  const toneClass = TONE_CLASS[transportKind];

  return (
    <div className="vmark-header-persistent-right">
      <button
        type="button"
        className={`vmark-settings-trigger ${settingsOpen ? 'is-active' : ''}`}
        onClick={onToggleSettings}
        title={
          settingsOpen
            ? m.header.closeSettingsTitle
            : hasUpdate && latestVersion
              ? fmt(m.header.updateAvailableTitle, { version: latestVersion })
              : m.header.openSettingsTitle
        }
      >
        <Settings size={13} />
        <span>{m.header.settings}</span>
        {hasUpdate && <span className="vmark-update-dot" aria-label={m.header.newVersionAria} />}
      </button>

      <div
        className="vmark-sync-pill-wrap"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <span className={`vmark-sync-pill ${toneClass}`}>
          {transportKind === 'ws' ? (
            <Wifi size={11} />
          ) : transportKind === 'connecting' ? (
            <Loader2 size={11} className="vmark-spin" />
          ) : (
            <Link2 size={11} />
          )}
          <span>{info.label}</span>
        </span>

        {tipVisible && (
          <div className="vmark-sync-speech-bubble" role="tooltip">
            <div className="vmark-sync-bubble-title">{info.title}</div>
            <div className="vmark-sync-bubble-body">{info.body}</div>
          </div>
        )}
      </div>
    </div>
  );
};

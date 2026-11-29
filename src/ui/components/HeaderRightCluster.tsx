import React, { useEffect, useRef, useState } from 'react';
import { Link2, Loader2, Settings, Wifi } from 'lucide-react';
import type { TransportKind } from '../../shared/protocol.js';

interface HeaderRightClusterProps {
  transportKind: TransportKind;
  settingsOpen: boolean;
  hasUpdate?: boolean;
  latestVersion?: string | null;
  onToggleSettings: () => void;
}

const SYNC_COPY: Record<
  TransportKind,
  { label: string; title: string; body: string; toneClass: string }
> = {
  ws: {
    label: '强化同步',
    title: '高速直连已开启（最佳状态）',
    body: '你敲下的每个字和鼠标框选的句子都会毫秒级实时同步给 AI，左侧 AI 改稿也能瞬间刷新到画面上，写长文最跟手、最稳妥。',
    toneClass: 'is-ws',
  },
  connecting: {
    label: '握手中',
    title: '正在连接高速通道…',
    body: '通常不到 1 秒即可连上。此时同步尚未完全跟手，建议等胶囊变成绿色的「强化同步」后再开始大段修改。',
    toneClass: 'is-connecting',
  },
  rpc: {
    label: '兜底同步',
    title: '当前为备用兼容同步',
    body: '高速通道暂未连上，已自动切至备用通道。文章照常会自动保存不丢字，但打字与框选同步会慢半拍，不如「强化同步」实时跟手。',
    toneClass: 'is-rpc',
  },
};

export const HeaderRightCluster: React.FC<HeaderRightClusterProps> = ({
  transportKind,
  settingsOpen,
  hasUpdate = false,
  latestVersion = null,
  onToggleSettings,
}) => {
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

  const info = SYNC_COPY[transportKind];

  return (
    <div className="vmark-header-persistent-right">
      <button
        type="button"
        className={`vmark-settings-trigger ${settingsOpen ? 'is-active' : ''}`}
        onClick={onToggleSettings}
        title={
          settingsOpen
            ? '关闭设置并返回'
            : hasUpdate && latestVersion
              ? `发现新版本 v${latestVersion} · 打开设置一键升级`
              : '打开 Amark 设置'
        }
      >
        <Settings size={13} />
        <span>设置</span>
        {hasUpdate && <span className="vmark-update-dot" aria-label="发现新版本" />}
      </button>

      <div
        className="vmark-sync-pill-wrap"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <span className={`vmark-sync-pill ${info.toneClass}`}>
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

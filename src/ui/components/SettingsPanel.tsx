import React from 'react';
import {
  ArrowLeft,
  Check,
  FileCode2,
  Monitor,
  Moon,
  Palette,
  Sliders,
  Sparkles,
  Sun,
} from 'lucide-react';
import type { AmarkSettings, TransportKind } from '../../shared/protocol.js';
import { HeaderRightCluster } from './HeaderRightCluster.js';

interface SettingsPanelProps {
  settings: AmarkSettings;
  effectiveTheme: 'light' | 'dark';
  workspaceRoot: string;
  transportKind: TransportKind;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AmarkSettings>) => void;
}

const FUTURE_SKINS = [
  { id: 'morandi', label: 'MO 莫兰迪矿物', badge: '待实装' },
  { id: 'absolutely', label: '✳️ 暖白羊皮纸', badge: '待实装' },
] as const;

const CJK_TEMPLATES = [
  {
    id: 'vmark-default',
    name: 'VMark 标准中文排版',
    desc: '当前生效：继承自 VMark 的中西文盘古间距、全半角标点归一与智能弯引号“”配对算法。',
    active: true,
    badge: '默认启用',
  },
  {
    id: 'light-novel-corner',
    name: '轻小说 · 直角引号「」',
    desc: '使用「」/『』引号体系，保留角色情绪连打省略号与感叹号。',
    active: false,
    badge: '模板预留',
  },
  {
    id: 'clean-no-space',
    name: '新媒体 · 无物理硬空格',
    desc: '修正中文标点与引号，但不向原稿插入中英文硬空格（仅保留视觉字距）。',
    active: false,
    badge: '模板预留',
  },
] as const;

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  settings,
  effectiveTheme,
  workspaceRoot,
  transportKind,
  onClose,
  onUpdateSettings,
}) => {
  const isSystemFollow = (settings.themeMode ?? 'system') === 'system';

  return (
    <div className="vmark-settings-page">
      <div className="vmark-toolbar">
        <div className="vmark-toolbar-group" style={{ flex: 1 }}>
          <button type="button" className="vmark-btn" onClick={onClose}>
            <ArrowLeft size={13} />
            <span>返回</span>
          </button>
          <span className="vmark-doc-title">Amark 设置</span>
        </div>

        <HeaderRightCluster
          transportKind={transportKind}
          settingsOpen={true}
          onToggleSettings={onClose}
        />
      </div>

      <div className="vmark-settings-body">
        {/* 1. Built-in Day/Night Skins (草墨石砚 × 幽森模式) + System Follow */}
        <section className="vmark-settings-card">
          <div className="vmark-settings-card-head">
            <div className="vmark-settings-card-title">
              <Palette size={14} />
              <span>外观模式与内置皮肤</span>
            </div>
            <button
              type="button"
              className={`vmark-follow-sys-btn ${isSystemFollow ? 'is-on' : ''}`}
              onClick={() =>
                onUpdateSettings({
                  themeMode: isSystemFollow ? effectiveTheme : 'system',
                })
              }
              title="开启后根据系统日夜状态自动在「草墨石砚」与「幽森模式」间切换"
            >
              <Monitor size={12} />
              <span>跟随系统夜间模式：{isSystemFollow ? '已开启' : '手动锁定'}</span>
            </button>
          </div>

          <div className="vmark-setting-row" style={{ borderTop: 'none', paddingTop: 2 }}>
            <div>
              <div className="vmark-setting-label">日夜切换策略</div>
              <div className="vmark-setting-sub">支持自动跟随系统日夜，或手动固定日间 / 夜间皮肤</div>
            </div>
            <div className="vmark-segmented">
              <button
                type="button"
                className={settings.themeMode === 'system' ? 'active' : ''}
                onClick={() => onUpdateSettings({ themeMode: 'system' })}
              >
                跟随系统
              </button>
              <button
                type="button"
                className={settings.themeMode === 'light' ? 'active' : ''}
                onClick={() =>
                  onUpdateSettings({ themeMode: 'light', skinPreset: 'meadow-inkstone' })
                }
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <Sun size={11} /> 日间
                </span>
              </button>
              <button
                type="button"
                className={settings.themeMode === 'dark' ? 'active' : ''}
                onClick={() =>
                  onUpdateSettings({ themeMode: 'dark', skinPreset: 'forest-night' })
                }
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <Moon size={11} /> 夜间
                </span>
              </button>
            </div>
          </div>

          <div className="vmark-skin-grid">
            <button
              type="button"
              className={`vmark-skin-option ${effectiveTheme === 'light' ? 'is-selected' : ''}`}
              onClick={() =>
                onUpdateSettings({ themeMode: 'light', skinPreset: 'meadow-inkstone' })
              }
              title="点击手动切换至日间皮肤：草墨石砚"
            >
              <span>🌱 草墨石砚（日间）</span>
              <span className="vmark-skin-badge">
                {effectiveTheme === 'light' ? (isSystemFollow ? '自动生效' : '当前锁定') : '点击切换'}
              </span>
            </button>

            <button
              type="button"
              className={`vmark-skin-option ${effectiveTheme === 'dark' ? 'is-selected' : ''}`}
              onClick={() =>
                onUpdateSettings({ themeMode: 'dark', skinPreset: 'forest-night' })
              }
              title="点击手动切换至夜间黑绿皮肤：幽森模式"
            >
              <span>🌲 幽森模式（夜间）</span>
              <span className="vmark-skin-badge">
                {effectiveTheme === 'dark' ? (isSystemFollow ? '自动生效' : '当前锁定') : '点击切换'}
              </span>
            </button>

            {FUTURE_SKINS.map((skin) => (
              <button
                key={skin.id}
                type="button"
                className="vmark-skin-option is-reserved"
                disabled
                title="更多内置皮肤将在后续版本开放"
              >
                <span>{skin.label}</span>
                <span className="vmark-skin-badge">{skin.badge}</span>
              </button>
            ))}
          </div>
        </section>

        {/* 2. Core Reserved: CJK Typography Templates & Custom Script */}
        <section className="vmark-settings-card">
          <div className="vmark-settings-card-head">
            <div className="vmark-settings-card-title">
              <Sparkles size={14} />
              <span>CJK 排版优化模板与自定义策略</span>
            </div>
            <span className="vmark-settings-tag is-green">VMark 内核</span>
          </div>
          <p className="vmark-settings-desc">
            控制右上角「⋯ → CJK排版优化（⌥⇧F）」所使用的规则模板。目前仅启用继承自 VMark 的标准算法。
          </p>

          <div className="vmark-tpl-list">
            {CJK_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className={`vmark-tpl-item ${tpl.active ? 'is-selected' : 'is-reserved'}`}
                disabled={!tpl.active}
              >
                <div className="vmark-tpl-main">
                  <div className="vmark-tpl-title-row">
                    {tpl.active && <Check size={12} />}
                    <span className="vmark-tpl-name">{tpl.name}</span>
                    <span className="vmark-skin-badge">{tpl.badge}</span>
                  </div>
                  <div className="vmark-tpl-desc">{tpl.desc}</div>
                </div>
              </button>
            ))}
          </div>

          <div className="vmark-custom-script-box">
            <div style={{ minWidth: 0 }}>
              <div className="vmark-tpl-name" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <FileCode2 size={13} />
                <span>自定义排版策略脚本（.mjs / .json）</span>
              </div>
              <div className="vmark-tpl-desc">
                底层已预留代码块/链接/YAML 安全保护区隔离接口，后续支持挂载个人专属排版脚本。
              </div>
            </div>
            <button type="button" className="vmark-btn" disabled title="自定义脚本挂载界面即将开放">
              + 导入策略脚本
            </button>
          </div>
        </section>

        {/* 3. Active Practical Editor Options */}
        <section className="vmark-settings-card">
          <div className="vmark-settings-card-head">
            <div className="vmark-settings-card-title">
              <Sliders size={14} />
              <span>阅读与写作偏好</span>
            </div>
          </div>

          <div className="vmark-setting-row">
            <div>
              <div className="vmark-setting-label">正文字号大小</div>
              <div className="vmark-setting-sub">调整右侧写作画布的阅读字号，不影响原文件</div>
            </div>
            <div className="vmark-segmented">
              <button
                type="button"
                className={settings.editorFontSize === 'sm' ? 'active' : ''}
                onClick={() => onUpdateSettings({ editorFontSize: 'sm' })}
              >
                紧凑
              </button>
              <button
                type="button"
                className={settings.editorFontSize === 'md' ? 'active' : ''}
                onClick={() => onUpdateSettings({ editorFontSize: 'md' })}
              >
                标准
              </button>
              <button
                type="button"
                className={settings.editorFontSize === 'lg' ? 'active' : ''}
                onClick={() => onUpdateSettings({ editorFontSize: 'lg' })}
              >
                舒适大字
              </button>
            </div>
          </div>

          <div className="vmark-setting-row">
            <div>
              <div className="vmark-setting-label">打开文档默认视图</div>
              <div className="vmark-setting-sub">新建或打开文档时优先进入的编辑模式</div>
            </div>
            <div className="vmark-segmented">
              <button
                type="button"
                className={settings.defaultMode === 'wysiwyg' ? 'active' : ''}
                onClick={() => onUpdateSettings({ defaultMode: 'wysiwyg' })}
              >
                预览编辑
              </button>
              <button
                type="button"
                className={settings.defaultMode === 'source' ? 'active' : ''}
                onClick={() => onUpdateSettings({ defaultMode: 'source' })}
              >
                源码
              </button>
            </div>
          </div>

          <div className="vmark-setting-row">
            <div>
              <div className="vmark-setting-label">常驻中西文视觉呼吸字距</div>
              <div className="vmark-setting-sub">
                预览编辑下自动为汉字与英文/数字间渲染微间距，不修改原稿字符
              </div>
            </div>
            <div className="vmark-segmented">
              <button
                type="button"
                className={settings.cjkVisualSpacing ? 'active' : ''}
                onClick={() => onUpdateSettings({ cjkVisualSpacing: true })}
              >
                开启
              </button>
              <button
                type="button"
                className={!settings.cjkVisualSpacing ? 'active' : ''}
                onClick={() => onUpdateSettings({ cjkVisualSpacing: false })}
              >
                关闭
              </button>
            </div>
          </div>

          <div className="vmark-settings-foot">
            <span>自动保存：停笔 450ms 实时落盘</span>
            <span title={workspaceRoot}>当前会话锁定工作区：{workspaceRoot}</span>
          </div>
        </section>
      </div>
    </div>
  );
};

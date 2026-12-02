import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Maximize2, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { SelectionInfo, VisualSelectionSource } from '../../shared/protocol.js';
import { computeCanvasBounds } from '../../shared/jsonCanvas.js';
import { useI18n } from '../i18n.js';
import {
  computeLightboxInitialView,
  extractVisualDomSelection,
  isInteractiveDiagramTextTarget,
  prepareLightboxSvg,
} from '../utils/diagramSelectionAndSvg.js';
import { JsonCanvasSurface, type JsonCanvasLightboxData } from './JsonCanvasPreview.js';
import { SelectionBubbleBar, type SelectionBubblePosition } from './SelectionBubbleBar.js';

export interface DiagramLightboxPayload {
  title?: string;
  svgHtml?: string;
  canvasData?: JsonCanvasLightboxData;
  rawSource?: string;
  sourceEmbed?: string;
  visualSource?: VisualSelectionSource;
}

interface DiagramLightboxModalProps {
  payload: DiagramLightboxPayload | null;
  fullMarkdown?: string;
  canPinSelection?: boolean;
  onSelectionChange?: (selection: SelectionInfo) => void;
  onPinSelection?: (selection: SelectionInfo) => void;
  onRequestNewChatAsk?: (selection: SelectionInfo) => void;
  onClose: () => void;
}

const clampScale = (next: number) => Math.min(4, Math.max(0.25, Number(next.toFixed(2))));

let lightboxInstanceSeq = 0;

export const DiagramLightboxModal: React.FC<DiagramLightboxModalProps> = ({
  payload,
  fullMarkdown = '',
  canPinSelection = true,
  onSelectionChange,
  onPinSelection,
  onRequestNewChatAsk,
  onClose,
}) => {
  const { m } = useI18n();
  const [scale, setScale] = useState(1);
  const [copied, setCopied] = useState(false);
  const [lightboxBubble, setLightboxBubble] = useState<SelectionBubblePosition | null>(null);
  const [justPinned, setJustPinned] = useState(false);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const prevFocusedRef = useRef<HTMLElement | null>(null);
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);
  const selSeqRef = useRef(0);
  const selectingTextRef = useRef(false);
  const dragStateRef = useRef<{
    dragging: boolean;
    moved: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({
    dragging: false,
    moved: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const preparedSvg = useMemo(() => {
    if (!payload?.svgHtml || payload.canvasData) return null;
    lightboxInstanceSeq += 1;
    return prepareLightboxSvg(payload.svgHtml, `lb${lightboxInstanceSeq}`);
  }, [payload?.svgHtml, payload?.canvasData]);

  const naturalDims = useMemo(() => {
    if (payload?.canvasData?.canvas) {
      const b = computeCanvasBounds(payload.canvasData.canvas.nodes);
      return {
        width: b.width,
        height: b.height,
      };
    }
    if (preparedSvg) {
      return {
        width: preparedSvg.naturalWidth,
        height: preparedSvg.naturalHeight,
      };
    }
    return { width: 760, height: 520 };
  }, [payload?.canvasData, preparedSvg]);

  const syncCanvasTransform = useCallback((nextScale: number, nextX: number, nextY: number) => {
    const el = canvasRef.current;
    if (!el) return;
    el.style.transform = `translate3d(${nextX}px, ${nextY}px, 0) scale(${nextScale})`;
  }, []);

  const applyScaleAndOffset = useCallback(
    (nextScale: number, nextOffset?: { x: number; y: number }) => {
      const clamped = clampScale(nextScale);
      scaleRef.current = clamped;
      if (nextOffset) {
        offsetRef.current = nextOffset;
      }
      setScale(clamped);
      syncCanvasTransform(clamped, offsetRef.current.x, offsetRef.current.y);
    },
    [syncCanvasTransform]
  );

  const resetToSmartFit = useCallback(() => {
    const vp = viewportRef.current;
    const vpW = vp?.clientWidth || (typeof window !== 'undefined' ? Math.round(window.innerWidth * 0.84) : 920);
    const vpH = vp?.clientHeight || (typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.76) : 620);
    const init = computeLightboxInitialView(naturalDims.width, naturalDims.height, vpW, vpH);
    setLightboxBubble(null);
    applyScaleAndOffset(init.scale, { x: init.offsetX, y: init.offsetY });
  }, [naturalDims.width, naturalDims.height, applyScaleAndOffset]);

  // Reset transform & capture keyboard focus so Space/Arrows/+/- never leak into ProseMirror behind the modal
  useEffect(() => {
    if (!payload) {
      setLightboxBubble(null);
      return;
    }
    prevFocusedRef.current =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    setCopied(false);
    setLightboxBubble(null);
    setJustPinned(false);

    resetToSmartFit();
    backdropRef.current?.focus({ preventScroll: true });

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      try {
        prevFocusedRef.current?.focus?.({ preventScroll: true });
      } catch {
        // ignore focus restore failure
      }
    };
  }, [payload?.svgHtml, payload?.canvasData, Boolean(payload), resetToSmartFit]);

  // Commit native text selection inside the Lightbox diagram on pointerup / mouseup
  useEffect(() => {
    if (!payload) return;
    const onWindowPointerUp = (e: Event) => {
      if ((e.target as Element | null)?.closest?.('.vmark-floating-drawer-anchor')) {
        return;
      }
      const wasPanDragging = dragStateRef.current.moved;
      selectingTextRef.current = false;
      if (wasPanDragging) return;
      window.requestAnimationFrame(() => {
        if (!canvasRef.current) return;
        const extracted = extractVisualDomSelection({
          scopeEl: canvasRef.current,
          fullMarkdown,
          fallbackBlockSource: payload.sourceEmbed || payload.rawSource || '',
          fallbackVisualSource:
            payload.visualSource ?? (payload.canvasData ? 'canvas' : 'mermaid'),
        });
        if (!extracted) {
          setLightboxBubble(null);
          return;
        }
        selSeqRef.current += 1;
        setJustPinned(false);
        onSelectionChange?.(extracted.selInfo);
        setLightboxBubble({
          anchorTop: extracted.anchorTop,
          anchorBottom: extracted.anchorBottom,
          anchorLeft: extracted.anchorLeft,
          selKey: selSeqRef.current,
          preferCollapsed: false,
          outOfView: false,
          sel: extracted.selInfo,
        });
      });
    };
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerUp);
    return () => {
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
    };
  }, [payload, fullMarkdown, onSelectionChange]);

  // Escape & keyboard +/- zoom inside lightbox
  useEffect(() => {
    if (!payload) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setLightboxBubble(null);
        applyScaleAndOffset(scaleRef.current + 0.25);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setLightboxBubble(null);
        applyScaleAndOffset(scaleRef.current - 0.25);
      } else if (e.key === '0' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        resetToSmartFit();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [payload, onClose, applyScaleAndOffset, resetToSmartFit]);

  // Native `{ passive: false }` wheel listener to zoom without scrolling `.vmark-editor-stage` or warning in console
  useEffect(() => {
    const vp = viewportRef.current;
    if (!payload || !vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setLightboxBubble(null);
      const delta = e.deltaY < 0 ? 0.15 : -0.15;
      applyScaleAndOffset(scaleRef.current + delta);
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [payload, applyScaleAndOffset]);

  if (!payload || typeof document === 'undefined') return null;

  const handleCopy = () => {
    if (!payload.rawSource) return;
    try {
      void navigator.clipboard?.writeText(payload.rawSource);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // clipboard optional
    }
  };

  const modalContent = (
    <div
      ref={backdropRef}
      tabIndex={-1}
      className="vmark-modal-backdrop vmark-diagram-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={payload.title || m.diagram.lightboxTitle}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="vmark-diagram-lightbox-card">
        <div className="vmark-diagram-lightbox-bar">
          <div className="vmark-diagram-lightbox-title">
            <Maximize2 size={13} />
            <span>{payload.title || m.diagram.lightboxTitle}</span>
          </div>
          <div className="vmark-diagram-lightbox-controls">
            <button
              type="button"
              className="vmark-btn"
              onClick={() => {
                setLightboxBubble(null);
                applyScaleAndOffset(scaleRef.current - 0.25);
              }}
              title={m.diagram.zoomOutTip}
            >
              <ZoomOut size={12} />
            </button>
            <button
              type="button"
              className="vmark-btn"
              style={{ minWidth: 48, justifyContent: 'center', fontFamily: 'var(--font-mono)' }}
              onClick={() => {
                setLightboxBubble(null);
                applyScaleAndOffset(1, { x: 0, y: offsetRef.current.y });
              }}
              title={m.diagram.zoomResetTip}
            >
              <span>{Math.round(scale * 100)}%</span>
            </button>
            <button
              type="button"
              className="vmark-btn"
              onClick={() => {
                setLightboxBubble(null);
                applyScaleAndOffset(scaleRef.current + 0.25);
              }}
              title={m.diagram.zoomInTip}
            >
              <ZoomIn size={12} />
            </button>
            <button
              type="button"
              className="vmark-btn"
              onClick={resetToSmartFit}
              title={m.diagram.zoomResetTip}
            >
              <RotateCcw size={12} />
            </button>
            {payload.rawSource && (
              <button type="button" className="vmark-btn" onClick={handleCopy}>
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? m.diagram.copiedBtn : m.diagram.copyBtn}</span>
              </button>
            )}
            <button
              type="button"
              className="vmark-btn"
              onClick={onClose}
              aria-label={m.diagram.closeBtn}
            >
              <X size={13} />
            </button>
          </div>
        </div>

        <div
          ref={viewportRef}
          className="vmark-diagram-lightbox-viewport"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            // Allow native drag-selection across diagram node labels unless Alt is held for forced pan
            if (!e.altKey && isInteractiveDiagramTextTarget(e.target)) {
              dragStateRef.current.dragging = false;
              dragStateRef.current.moved = false;
              selectingTextRef.current = true;
              setLightboxBubble(null);
              return;
            }
            selectingTextRef.current = false;
            dragStateRef.current = {
              dragging: true,
              moved: false,
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
              origX: offsetRef.current.x,
              origY: offsetRef.current.y,
            };
            canvasRef.current?.classList.add('is-dragging');
            try {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            } catch {
              // synthetic events in JSDOM may not implement setPointerCapture
            }
          }}
          onPointerMove={(e) => {
            const st = dragStateRef.current;
            if (!st.dragging) return;
            const dx = e.clientX - st.startX;
            const dy = e.clientY - st.startY;
            if (!st.moved && Math.hypot(dx, dy) >= 3) {
              st.moved = true;
              setLightboxBubble(null);
            }
            const nextX = st.origX + dx;
            const nextY = st.origY + dy;
            offsetRef.current = { x: nextX, y: nextY };
            if (rafRef.current === null) {
              rafRef.current = window.requestAnimationFrame(() => {
                rafRef.current = null;
                syncCanvasTransform(
                  scaleRef.current,
                  offsetRef.current.x,
                  offsetRef.current.y
                );
              });
            }
          }}
          onPointerUp={(e) => {
            const st = dragStateRef.current;
            if (!st.dragging) return;
            const wasClick = !st.moved;
            st.dragging = false;
            window.setTimeout(() => {
              dragStateRef.current.moved = false;
            }, 0);
            canvasRef.current?.classList.remove('is-dragging');
            try {
              (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            if (wasClick) {
              setLightboxBubble(null);
              try {
                window.getSelection?.()?.removeAllRanges();
              } catch {
                // ignore
              }
            }
          }}
          onPointerCancel={() => {
            dragStateRef.current.dragging = false;
            canvasRef.current?.classList.remove('is-dragging');
          }}
        >
          <div
            ref={canvasRef}
            className="vmark-diagram-lightbox-canvas"
            style={{
              transform: 'translate3d(0px, 0px, 0) scale(1)',
            }}
            {...(payload.canvasData
              ? {}
              : { dangerouslySetInnerHTML: { __html: preparedSvg?.html ?? '' } })}
          >
            {payload.canvasData ? <JsonCanvasSurface data={payload.canvasData} /> : null}
          </div>
        </div>
      </div>
      {lightboxBubble && (
        <SelectionBubbleBar
          position={lightboxBubble}
          justPinned={justPinned}
          canPin={canPinSelection && Boolean(onPinSelection)}
          inLightbox
          onPin={() => {
            onPinSelection?.(lightboxBubble.sel);
            setJustPinned(true);
          }}
          onRequestNewChatAsk={(sel) => {
            onClose();
            onRequestNewChatAsk?.(sel);
          }}
        />
      )}
    </div>
  );

  return createPortal(modalContent, document.body);
};

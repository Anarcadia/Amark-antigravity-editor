import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Maximize2, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useI18n } from '../i18n.js';
import { JsonCanvasSurface, type JsonCanvasLightboxData } from './JsonCanvasPreview.js';

export interface DiagramLightboxPayload {
  title?: string;
  svgHtml?: string;
  canvasData?: JsonCanvasLightboxData;
  rawSource?: string;
}

interface DiagramLightboxModalProps {
  payload: DiagramLightboxPayload | null;
  onClose: () => void;
}

const clampScale = (next: number) => Math.min(4, Math.max(0.25, Number(next.toFixed(2))));

export const DiagramLightboxModal: React.FC<DiagramLightboxModalProps> = ({
  payload,
  onClose,
}) => {
  const { m } = useI18n();
  const [scale, setScale] = useState(1);
  const [copied, setCopied] = useState(false);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const prevFocusedRef = useRef<HTMLElement | null>(null);
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);
  const dragStateRef = useRef<{
    dragging: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ dragging: false, pointerId: -1, startX: 0, startY: 0, origX: 0, origY: 0 });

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

  // Reset transform & capture keyboard focus so Space/Arrows/+/- never leak into ProseMirror behind the modal
  useEffect(() => {
    if (!payload) return;
    prevFocusedRef.current =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    setScale(1);
    setCopied(false);

    const focusTimer = window.setTimeout(() => {
      syncCanvasTransform(1, 0, 0);
      backdropRef.current?.focus({ preventScroll: true });
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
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
  }, [payload?.svgHtml, payload?.canvasData, Boolean(payload), syncCanvasTransform]);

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
        applyScaleAndOffset(scaleRef.current + 0.25);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        applyScaleAndOffset(scaleRef.current - 0.25);
      } else if (e.key === '0' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        applyScaleAndOffset(1, { x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [payload, onClose, applyScaleAndOffset]);

  // Native `{ passive: false }` wheel listener to zoom without scrolling `.vmark-editor-stage` or warning in console
  useEffect(() => {
    const vp = viewportRef.current;
    if (!payload || !vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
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
              onClick={() => applyScaleAndOffset(scaleRef.current - 0.25)}
              title={m.diagram.zoomOutTip}
            >
              <ZoomOut size={12} />
            </button>
            <button
              type="button"
              className="vmark-btn"
              style={{ minWidth: 48, justifyContent: 'center', fontFamily: 'var(--font-mono)' }}
              onClick={() => applyScaleAndOffset(1, { x: 0, y: 0 })}
              title={m.diagram.zoomResetTip}
            >
              <span>{Math.round(scale * 100)}%</span>
            </button>
            <button
              type="button"
              className="vmark-btn"
              onClick={() => applyScaleAndOffset(scaleRef.current + 0.25)}
              title={m.diagram.zoomInTip}
            >
              <ZoomIn size={12} />
            </button>
            <button
              type="button"
              className="vmark-btn"
              onClick={() => applyScaleAndOffset(1, { x: 0, y: 0 })}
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
            dragStateRef.current = {
              dragging: true,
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
            const nextX = st.origX + (e.clientX - st.startX);
            const nextY = st.origY + (e.clientY - st.startY);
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
            if (!dragStateRef.current.dragging) return;
            dragStateRef.current.dragging = false;
            canvasRef.current?.classList.remove('is-dragging');
            try {
              (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
            } catch {
              // ignore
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
              : { dangerouslySetInnerHTML: { __html: payload.svgHtml ?? '' } })}
          >
            {payload.canvasData ? <JsonCanvasSurface data={payload.canvasData} /> : null}
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};

import type { KeyboardEvent as ReactKey, PointerEvent as ReactPointer } from 'react';

const margin = 8;
const initial = { x: 1, y: 0.26 };
const editorSelector = [
  '#prompt-textarea',
  '[role="textbox"][contenteditable]:not([contenteditable="false"])',
  '[role="textbox"] [contenteditable]:not([contenteditable="false"])',
  '[role="textbox"][aria-label="询问 ChatGPT"]',
  '[role="textbox"][aria-label="Ask ChatGPT"]',
].join(', ');
const composerSelector = 'form, [data-testid="composer"], [data-thread-scroll-footer]';
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export function positionPlayer(host: HTMLElement) {
  let anchor = initial;
  let editor: HTMLElement | undefined;
  let composer: HTMLElement | undefined;
  let pending = 0;
  let drag: { pointer: number; x: number; y: number; left: number; top: number } | undefined;
  const viewport = window.visualViewport;

  function bounds() {
    const left = (viewport?.offsetLeft ?? 0) + margin;
    const top = (viewport?.offsetTop ?? 0) + margin;
    const width = Math.max(1, (viewport?.width ?? innerWidth) - 2 * margin);
    const viewportBottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight);
    const rect = composer?.getBoundingClientRect();
    const editorRect = editor?.getBoundingClientRect();
    const topOfComposer = editorRect && editorRect.height > 0 && editorRect.top < viewportBottom &&
      editorRect.bottom > top && rect && rect.height > 0
      ? Math.max(Math.min(editorRect.top, rect.top), editorRect.top - 120)
      : undefined;
    const bottom = topOfComposer === undefined
      ? viewportBottom - ((viewport?.height ?? innerHeight) >= 240 ? 88 : margin)
      : Math.min(viewportBottom - margin, topOfComposer - 12);
    return { left, top, width, height: Math.max(0, bottom - top) };
  }

  const measures = new ResizeObserver(schedule);
  measures.observe(host);
  function locateComposer() {
    const candidates = document.querySelectorAll<HTMLElement>(editorSelector);
    let next: HTMLElement | undefined;
    let nextBottom = -Infinity;
    for (const candidate of candidates) {
      const rect = candidate.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && candidate.checkVisibility({ visibilityProperty: true }) &&
          rect.bottom > nextBottom) {
        next = candidate;
        nextBottom = rect.bottom;
      }
    }
    const nextComposer = next?.closest<HTMLElement>(composerSelector) ?? next;
    if (editor === next && composer === nextComposer) return;
    if (editor) measures.unobserve(editor);
    if (composer && composer !== editor) measures.unobserve(composer);
    editor = next;
    composer = nextComposer;
    if (editor) measures.observe(editor);
    if (composer && composer !== editor) measures.observe(composer);
  }

  function place(point?: { left: number; top: number }) {
    const area = bounds();
    host.style.setProperty('--dock-safe-width', area.width + 'px');
    host.style.setProperty('--dock-safe-height', area.height + 'px');
    host.toggleAttribute('data-composer-fullscreen', area.height < 40);
    host.toggleAttribute('data-short-dock', area.height < 182);
    const box = host.getBoundingClientRect();
    const left = clamp(point?.left ?? area.left + area.width * anchor.x - box.width, area.left, area.left + Math.max(0, area.width - box.width));
    const top = clamp(point?.top ?? area.top + area.height * anchor.y, area.top, area.top + Math.max(0, area.height - box.height));
    host.style.setProperty('--dock-left', left + 'px');
    host.style.setProperty('--dock-top', top + 'px');
    if (point) {
      anchor = {
        x: (left + box.width - area.left) / area.width,
        y: area.height > 0 ? (top - area.top) / area.height : anchor.y,
      };
    }
  }

  function schedule() {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      locateComposer();
      if (!drag) place();
    });
  }

  new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true });
  window.addEventListener('resize', schedule);
  window.addEventListener('scroll', schedule, { capture: true, passive: true });
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  schedule();

  function end(event: ReactPointer<HTMLButtonElement>) {
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    host.removeAttribute('data-dragging');
    schedule();
  }

  return {
    onPointerDown(event: ReactPointer<HTMLButtonElement>) {
      if (drag || !event.isPrimary || event.button !== 0) return;
      const { left, top } = host.getBoundingClientRect();
      drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left, top };
      event.currentTarget.setPointerCapture(event.pointerId);
      host.setAttribute('data-dragging', '');
    },
    onPointerMove(event: ReactPointer<HTMLButtonElement>) {
      if (drag?.pointer !== event.pointerId) return;
      place({ left: drag.left + event.clientX - drag.x, top: drag.top + event.clientY - drag.y });
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
    onKeyDown(event: ReactKey<HTMLButtonElement>) {
      const step = event.shiftKey ? 40 : 12;
      const { left, top } = host.getBoundingClientRect();
      switch (event.key) {
        case 'ArrowLeft': place({ left: left - step, top }); break;
        case 'ArrowRight': place({ left: left + step, top }); break;
        case 'ArrowUp': place({ left, top: top - step }); break;
        case 'ArrowDown': place({ left, top: top + step }); break;
        case 'Home': anchor = initial; place(); break;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

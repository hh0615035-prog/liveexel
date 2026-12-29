// The read-only canvas of a public view page (P40): the tables of a public link at their
// positions, in a view that pans and zooms like the app's canvas (the same viewport maths, keys
// and styles), each with a read-only grid. Nothing can be edited, moved or resized, and web
// addresses in values are plain text, never links. Values and styles come from the server.
import type { PublicTable, PublicView } from '@livetables/contracts';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { applyViewKey, focusedBox, viewKeyAction, wheelZooms } from '../canvas/Canvas.js';
import {
  HOME,
  ZOOM_STEP,
  fitTables,
  panBy,
  pinchOf,
  pinchStep,
  revealBox,
  visibleTables,
  wheelFactor,
  zoomAt,
  type Point,
  type Size,
  type Viewport,
} from '../canvas/viewport.js';
import { Grid } from '../grid/Grid.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { ROW_HEIGHT_PX } from '../preferences.js';
import { tableModelOf } from '../table/table-model.js';
import { Button } from '../ui/Button.js';
import { IconButton } from '../ui/IconButton.js';
import { FitIcon, MinusIcon, PlusIcon } from '../ui/icons.js';

const NO_SIZE: Size = { width: 0, height: 0 };

const isOverGrid = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('[role="grid"]') !== null;

/** One table: its name and its read-only grid, at its position and size. */
function PublicTableFrame({ table, zoom }: { readonly table: PublicTable; readonly zoom: number }) {
  const model = tableModelOf(table);
  return (
    <div
      className="table-frame table-frame--public"
      data-table-id={table.id}
      style={{
        left: table.position.x,
        top: table.position.y,
        width: table.size.width,
        height: table.size.height,
      }}
    >
      <section className="table-view" aria-labelledby={`public-table-${table.id}-title`}>
        <div className="table-view__header">
          <h2 id={`public-table-${table.id}-title`} className="table-view__title">
            {table.name}
          </h2>
        </div>
        <div className="table-view__grid">
          <Grid
            label={table.name}
            columns={model.columns}
            rows={model.rows}
            valueAt={model.valueAt}
            styleAt={model.styleAt}
            merges={model.merges}
            rowHeight={ROW_HEIGHT_PX.comfortable}
            scale={zoom}
            plainLinks
          />
        </div>
      </section>
    </div>
  );
}

export interface PublicCanvasProps {
  readonly view: PublicView;
  /** The view to start with; absent: fit all tables once the canvas has a size. */
  readonly initialView?: Viewport;
  /** The viewport's size before it is measured (server rendering and tests). */
  readonly initialSize?: Size;
}

export function PublicCanvas({ view: shown, initialView, initialSize }: PublicCanvasProps) {
  const { t } = useI18n();
  const { tables } = shown;
  const [view, setView] = useState<Viewport>(initialView ?? HOME);
  const [size, setSize] = useState<Size | undefined>(initialSize);
  const viewportRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef<Size>(initialSize ?? NO_SIZE);
  const fitted = useRef(initialView !== undefined);
  // Pointers down on the background: one pans, two pinch.
  const pointers = useRef(new Map<number, Point>());

  // The viewport's size, kept up to date.
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (element === null) return;
    const measure = () => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      sizeRef.current = next;
      setSize(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  // Fit all tables once the canvas has a size.
  useEffect(() => {
    if (size === undefined || fitted.current) return;
    fitted.current = true;
    setView(fitTables(tables, size));
  }, [size, tables]);

  // Wheel zoom (over a grid the wheel scrolls it, unless Ctrl is held).
  useEffect(() => {
    const element = viewportRef.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!wheelZooms(isOverGrid(event.target), event.ctrlKey)) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const at = { x: event.clientX - box.left, y: event.clientY - box.top };
      const factor = wheelFactor(event.deltaY, event.deltaMode);
      setView((current) => zoomAt(current, at, factor));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', onWheel);
    };
  }, []);

  const zoomBy = (factor: number) => {
    setView((current) => applyViewKey(current, { kind: 'zoom', factor }, sizeRef.current));
  };

  const localPoint = (event: ReactPointerEvent): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const isBackground = (event: ReactPointerEvent) =>
    event.target === event.currentTarget ||
    (event.target instanceof Element && event.target.classList.contains('canvas__layer'));

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isBackground(event) || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, localPoint(event));
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const before = pointers.current.get(event.pointerId);
    if (before === undefined) return;
    const after = localPoint(event);
    const others = [...pointers.current].filter(([id]) => id !== event.pointerId);
    pointers.current.set(event.pointerId, after);
    const other = others[0]?.[1];
    if (other === undefined) {
      setView((current) => panBy(current, after.x - before.x, after.y - before.y));
    } else {
      setView((current) => pinchStep(current, pinchOf(before, other), pinchOf(after, other)));
    }
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const action = viewKeyAction(event.key);
    if (action === undefined) return;
    event.preventDefault();
    setView((current) => applyViewKey(current, action, sizeRef.current));
  };

  const inView = visibleTables(tables, view, size ?? NO_SIZE);

  return (
    <div className="canvas canvas--public">
      <div className="canvas__toolbar" role="toolbar" aria-label={t('canvas.toolbar')}>
        <IconButton
          label={t('canvas.zoomOut')}
          icon={<MinusIcon />}
          onClick={() => {
            zoomBy(1 / ZOOM_STEP);
          }}
        />
        <span className="canvas__zoom">
          {t('canvas.zoomLevel', { percent: Math.round(view.zoom * 100) })}
        </span>
        <IconButton
          label={t('canvas.zoomIn')}
          icon={<PlusIcon />}
          onClick={() => {
            zoomBy(ZOOM_STEP);
          }}
        />
        <Button
          onClick={() => {
            setView((current) => applyViewKey(current, { kind: 'reset' }, sizeRef.current));
          }}
        >
          {t('canvas.zoomReset')}
        </Button>
        <Button
          onClick={() => {
            setView(fitTables(tables, sizeRef.current));
          }}
        >
          <FitIcon />
          {t('canvas.fit')}
        </Button>
      </div>
      <div className="canvas__body">
        <div
          ref={viewportRef}
          className="canvas__viewport"
          tabIndex={0}
          aria-label={t('canvas.viewport')}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onLostPointerCapture={onPointerEnd}
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            const focused = focusedBox(event);
            if (focused === undefined) return;
            setView((current) => revealBox(current, focused.box, focused.size));
          }}
        >
          <div
            className="canvas__layer"
            style={{
              transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.zoom)})`,
            }}
          >
            {inView.map((table) => (
              <PublicTableFrame key={table.id} table={table} zoom={view.zoom} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

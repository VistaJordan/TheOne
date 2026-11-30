// The pinned work orders along the bottom of the screen (Elise, 2026-11-30):
// one tab per pin, like a spreadsheet's sheet tabs. A click opens the work
// order on Overview; × unpins it; a tab can be dragged to another place.
// Drawn by AppShell under the page; nothing at all while nothing is pinned.

import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useWoPins } from '../lib/woPins';
import { Icon } from './Icon';

export function PinnedWoBar() {
  const { pins, unpin, move } = useWoPins();
  const { pathname } = useLocation();
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  if (pins.length === 0) return null;

  // The work order open now, by its address (/work-orders/<WO #>…).
  const m = /^\/work-orders\/([^/]+)/.exec(pathname);
  const openWo = m ? decodeURIComponent(m[1]) : null;

  return (
    <nav className="wopins" aria-label="Pinned work orders">
      <span className="wopins-head" title="Pin a work order from its page to keep it here">
        <Icon name="pushpin" size={12} />
        Pinned
      </span>
      <div className="wopins-row" role="list">
        {pins.map((p, i) => {
          const active = openWo === p.wo;
          return (
            <div
              key={p.wo}
              role="listitem"
              className={`wopins-tab${active ? ' is-active' : ''}${dragOver === i && dragFrom !== i ? ' is-drop' : ''}`}
              draggable
              onDragStart={(e) => {
                setDragFrom(i);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', p.wo);
              }}
              onDragOver={(e) => {
                if (dragFrom === null) return;
                e.preventDefault();
                setDragOver(i);
              }}
              onDragLeave={() => setDragOver((d) => (d === i ? null : d))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragFrom !== null) move(dragFrom, i);
                setDragFrom(null);
                setDragOver(null);
              }}
              onDragEnd={() => {
                setDragFrom(null);
                setDragOver(null);
              }}
            >
              <Link
                to={`/work-orders/${encodeURIComponent(p.wo)}`}
                className="wopins-open"
                aria-current={active ? 'page' : undefined}
                title={p.label ? `${p.wo} · ${p.label}` : p.wo}
                draggable={false}
              >
                <span className="wopins-wo">{p.wo}</span>
                {p.label && <span className="wopins-label">{p.label}</span>}
              </Link>
              <button
                type="button"
                className="wopins-close"
                aria-label={`Unpin ${p.wo}`}
                title="Unpin"
                onClick={() => unpin(p.wo)}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          );
        })}
      </div>
    </nav>
  );
}

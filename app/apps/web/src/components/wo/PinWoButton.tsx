// Pin / Unpin in the work-order header (Elise, 2026-11-30): a pinned work
// order stays as a tab along the bottom of every screen (PinnedWoBar).

import { useWoPins } from '../../lib/woPins';
import { Icon } from '../Icon';

export function PinWoButton({ woNumber, label }: { woNumber: string; label: string | null }) {
  const { isPinned, pin, unpin, loaded } = useWoPins();
  const pinned = isPinned(woNumber);
  return (
    <button
      type="button"
      className={`icon-btn${pinned ? ' is-pinned' : ''}`}
      data-tour="wo-pin"
      aria-label="Pin"
      aria-pressed={pinned}
      disabled={!loaded}
      onClick={() => (pinned ? unpin(woNumber) : pin({ wo: woNumber, label }))}
      title={
        pinned
          ? 'Unpin — remove this work order from the tabs at the bottom of the screen'
          : 'Pin — keep this work order as a tab at the bottom of every screen'
      }
    >
      <Icon name="pushpin" size={14} />
    </button>
  );
}

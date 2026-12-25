// Holo, drawn (0261): the OBI hologram O with a face. Five moods; `arms` adds
// the hands (the button and the avatars show the head alone).

export type HoloMood = 'hi' | 'listen' | 'think' | 'happy' | 'bug';

const v = (name: string) => `var(--holo-${name})`;

const EYES: Record<HoloMood, { d: string; glint?: string }> = {
  hi: { d: 'M72 74h16v20H72zM112 74h16v20h-16z', glint: 'M83 74h5v6h-5zM123 74h5v6h-5z' },
  listen: { d: 'M75 70h12l5 5v14l-5 5H75l-5-5V75zM113 70h12l5 5v14l-5 5h-12l-5-5V75z', glint: 'M83 74h5v6h-5zM121 74h5v6h-5z' },
  think: { d: 'M76 68h15v14H76zM116 68h15v14h-15z', glint: 'M86 68h5v5h-5zM126 68h5v5h-5z' },
  happy: { d: 'M70 90l10-12 10 12M110 90l10-12 10 12' },
  bug: { d: 'M71 78h18v12H71zM111 78h18v12h-18z', glint: 'M84 78h5v5h-5zM124 78h5v5h-5z' },
};
const MOUTH: Record<HoloMood, string> = {
  hi: 'M84 106l7 7h18l7-7',
  listen: 'M94 109h12',
  think: 'M88 109h5M98 109h5M108 109h5',
  happy: 'M82 103h36l-9 12H91z',
  bug: 'M88 107l5 5h14l5-5',
};

function Mitt({ x, y }: { x: number; y: number }) {
  return (
    <path
      transform={`translate(${x} ${y})`}
      d="M-10-13h20l5 6v14l-5 6h-20l-5-6V-7z"
      style={{ fill: v('face'), stroke: v('edge') }}
      strokeWidth="3"
      strokeLinejoin="round"
    />
  );
}

/** What the right hand holds: a wave, a pencil, a magnifier, a thumb, a wrench. */
function RightHand({ mood }: { mood: HoloMood }) {
  const line = { fill: 'none', strokeLinecap: 'round' } as const;
  switch (mood) {
    case 'hi':
      return (
        <g transform="rotate(16 178 84)">
          <path d="M168 74V60M177 72V55M186 74V61" style={{ stroke: v('edge') }} strokeWidth="8" {...line} />
          <Mitt x={178} y={84} />
        </g>
      );
    case 'listen':
      return (
        <>
          <path d="M158 158l22-36" style={{ stroke: v('pencil') }} strokeWidth="7" {...line} />
          <path d="M158 158l3-6" style={{ stroke: v('base') }} strokeWidth="7" {...line} />
          <Mitt x={176} y={130} />
        </>
      );
    case 'think':
      return (
        <>
          <circle cx="176" cy="66" r="17" style={{ fill: v('lens'), stroke: v('base') }} strokeWidth="6" />
          <path d="M174 84l-1 22" style={{ stroke: v('base') }} strokeWidth="8" {...line} />
          <Mitt x={174} y={112} />
          <path d="M167 61q4-6 10-5" style={{ stroke: v('glint') }} strokeWidth="4" {...line} />
        </>
      );
    case 'happy':
      return (
        <>
          <path d="M173 92V72" style={{ stroke: v('edge') }} strokeWidth="11" {...line} />
          <Mitt x={178} y={98} />
          <path d="M178 95h9M178 101h9" style={{ stroke: v('edge') }} strokeWidth="2.5" fill="none" />
        </>
      );
    case 'bug':
      return (
        <>
          <path d="M178 104l-2-34" style={{ stroke: v('tool') }} strokeWidth="10" {...line} />
          <path d="M161 56a16 16 0 1 0 29-4l-6 12-11 0-5-10z" style={{ fill: v('tool') }} />
          <Mitt x={178} y={108} />
        </>
      );
  }
}

export function HoloFace({ mood = 'hi', size, arms = false }: { mood?: HoloMood; size: number; arms?: boolean }) {
  const eyes = EYES[mood];
  return (
    <svg width={size} height={size} viewBox={arms ? '0 0 200 200' : '26 12 148 148'} aria-hidden="true" focusable="false">
      <path d="M74 180L24 40h152l-50 140z" style={{ fill: v('beam') }} fillOpacity=".16" />
      <path d="M88 180L56 40h88l-32 140z" style={{ fill: v('beam') }} fillOpacity=".16" />
      <ellipse cx="100" cy="178" rx="50" ry="8" fill="none" style={{ stroke: v('beam') }} strokeWidth="3" />
      <rect x="66" y="178" width="68" height="13" rx="6.5" style={{ fill: v('base') }} />
      <rect x="76" y="181" width="48" height="4" rx="2" style={{ fill: v('light') }} />
      {arms && <Mitt x={22} y={112} />}
      <path d="M60 28h80l22 22v72l-22 22H60l-22-22V50z" style={{ fill: v('face') }} />
      <path d="M140 28l22 22v72l-22 22h-14l18-22V50l-18-22z" style={{ fill: v('edge') }} />
      <path d="M66 46h68l10 10v60l-10 10H66l-10-10V56z" style={{ fill: v('screen') }} />
      <g className="holo-eyes">
        {mood === 'happy' ? (
          <path d={eyes.d} fill="none" style={{ stroke: v('light') }} strokeWidth="6.5" strokeLinejoin="round" strokeLinecap="round" />
        ) : (
          <path d={eyes.d} style={{ fill: v('light') }} />
        )}
        {eyes.glint && <path d={eyes.glint} style={{ fill: v('glint') }} />}
      </g>
      <path
        d={MOUTH[mood]}
        style={{ fill: mood === 'happy' ? v('light') : 'none', stroke: v('light') }}
        strokeWidth="5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path d="M60 28h80l5 5H55z" style={{ fill: v('top') }} />
      <path d="M40 36h120M40 44h120M40 52h120M40 60h120M40 68h120M40 76h120M40 84h120M40 92h120M40 100h120M40 108h120M40 116h120M40 124h120M40 132h120M40 140h120" style={{ stroke: v('glint') }} strokeOpacity=".13" strokeWidth="2" fill="none" />
      {arms && <RightHand mood={mood} />}
    </svg>
  );
}

/** The head in a round badge. */
export function HoloBadge({ mood, size }: { mood: HoloMood; size: number }) {
  return (
    <span className="holo-badge" style={{ width: size, height: size }}>
      <HoloFace mood={mood} size={Math.round(size * 0.9)} />
    </span>
  );
}

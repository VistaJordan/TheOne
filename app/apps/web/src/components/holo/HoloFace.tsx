// Komobi, drawn (0261; the girl robot since 2026-12-25, Elise): white spiky hair,
// thick eyebrows, two ringed puffs and a pastel green suit, on her own with
// nothing behind her. Five moods. `arms={false}` is the head without its puffs, for small
// sizes, where they are only noise.
// Her colours are the --holo-* tokens.

export type HoloMood = 'hi' | 'listen' | 'think' | 'happy' | 'bug';

const c = (name: string) => `var(--holo-${name})`;
const ROUND = { strokeLinejoin: 'round', strokeLinecap: 'round' } as const;

/** A line with the dark outline around it: an arm, a finger, a tool. */
function Limb({ d, w, color }: { d: string; w: number; color: string }) {
  return (
    <>
      <path d={d} fill="none" stroke={c('ink')} strokeWidth={w} {...ROUND} />
      <path d={d} fill="none" stroke={c(color)} strokeWidth={w - 8} {...ROUND} />
    </>
  );
}

const Hand = ({ x, y }: { x: number; y: number }) => <circle cx={x} cy={y} r="12" fill={c('green')} stroke={c('ink')} strokeWidth="4" />;

/** Her raised hand and what it holds: a wave, a pencil, a magnifier, a thumb, a wrench. */
function RaisedHand({ mood }: { mood: HoloMood }) {
  const arm = (x: number, y: number) => <Limb d={`M156 194Q178 206 ${x} ${y}`} w={17} color="suit" />;
  switch (mood) {
    case 'hi':
      return (
        <>
          {arm(200, 176)}
          <Limb d="M192 168l-5-13M200 166v-15M208 168l6-12" w={13} color="green" />
          <Hand x={200} y={176} />
        </>
      );
    case 'listen':
      return (
        <>
          {arm(190, 192)}
          <Limb d="M176 212l26-40" w={13} color="pencil" />
          <Hand x={190} y={192} />
        </>
      );
    case 'think':
      return (
        <>
          {arm(194, 190)}
          <path d="M195 186l7-20" stroke={c('ink')} strokeWidth="9" {...ROUND} />
          <circle cx="207" cy="151" r="17" fill={c('lens')} fillOpacity=".85" stroke={c('ink')} strokeWidth="6" />
          <Hand x={194} y={190} />
        </>
      );
    case 'happy':
      return (
        <>
          {arm(196, 186)}
          <Limb d="M196 180v-20" w={14} color="green" />
          <Hand x={196} y={186} />
        </>
      );
    case 'bug':
      return (
        <>
          {arm(194, 190)}
          <Limb d="M194 190l8-36" w={15} color="tool" />
          <path d="M192 146a14 14 0 1 0 24 3l-9 6-7-4 1-9z" fill={c('tool')} stroke={c('ink')} strokeWidth="4" {...ROUND} />
          <Hand x={194} y={190} />
        </>
      );
  }
}

/** One puff, on her left; `flip` draws the other. */
function Puff({ flip = false }: { flip?: boolean }) {
  return (
    <g transform={`${flip ? 'translate(240 0) scale(-1 1) ' : ''}rotate(13 172 118) translate(120 4)`}>
      <path d="M109.4 110.5Q110.1 97.1 118.1 90.6L116.5 111.5Q126.6 102.6 137.6 103.6L121.3 119.0Q135.6 119.1 143.9 127.0L121.3 129.0Q132.5 138.1 133.8 148.9L116.5 136.5Q118.8 149.9 112.5 158.0L109.4 137.5Z" fill={c('hair')} stroke={c('ink')} strokeWidth="4" {...ROUND} />
      {([[103, 18], [91, 23], [78, 24], [65, 20]] as const).map(([x, r]) => (
        <g key={x}>
          <ellipse cx={x} cy="124" rx="12" ry={r} fill={c('puff')} stroke={c('ink')} strokeWidth="4" />
          <path d={`M${x + 2} ${131 - r}q5 5 5 ${r - 8}`} fill="none" stroke={c('shine')} strokeWidth="5" {...ROUND} />
        </g>
      ))}
    </g>
  );
}

/** `s` is the side: -1 her right eye, 1 her left. */
function Eye({ x, s, mood }: { x: number; s: 1 | -1; mood: HoloMood }) {
  const lash = { fill: 'none', stroke: c('ink'), strokeWidth: 4, ...ROUND } as const;
  if (mood === 'happy') {
    return (
      <>
        <path d={`M${x - 13} 124q13-19 26 0`} {...lash} strokeWidth={6} />
        <path d={`M${x + s * 13} 124l${s * 6}-3`} {...lash} />
      </>
    );
  }
  const up = mood === 'think' ? -3 : 0;
  const h = mood === 'bug' ? 12 : 17;
  const top = 125 + up - h;
  return (
    <>
      <ellipse cx={x} cy="121" rx="15" ry={h + 1} fill={c('glint')} />
      <ellipse cx={x} cy={122 + up} rx="12" ry={h - 2} fill={c('eye')} stroke={c('eye-ring')} strokeWidth="2.5" />
      <ellipse cx={x} cy={123 + up} rx="4.5" ry="6.5" fill={c('pupil')} />
      <circle cx={x + 5} cy={114 + up} r="4.5" fill={c('glint')} />
      <circle cx={x - 5} cy={130 + up} r="2.5" fill={c('glint')} />
      <path d={`M${x - 5} ${123 + h}l-1 4M${x + 3} ${123 + h}l1 4`} {...lash} strokeWidth={2.5} />
      <path d={`M${x - s * 12} ${top}Q${x} ${top - 10} ${x + s * 14} ${top}l${s * 6}-4M${x + s * 13} ${top + 4}h${s * 7}`} {...lash} />
    </>
  );
}

function Brow({ x, s, mood }: { x: number; s: 1 | -1; mood: HoloMood }) {
  const puzzled = mood === 'think' && s > 0;
  const turn = s * (mood === 'bug' ? 14 : puzzled ? -16 : mood === 'think' ? -7 : 9);
  const y = puzzled ? 88 : 92;
  return <rect x={x - 13} y={y - 6} width="26" height="12" rx="3.6" fill={c('brow')} transform={`rotate(${turn} ${x} ${y})`} />;
}

function Mouth({ mood }: { mood: HoloMood }) {
  if (mood === 'happy') return <path d="M108 141h24q-2 13-12 13t-12-13z" fill={c('mouth')} stroke={c('lip')} strokeWidth="3" {...ROUND} />;
  if (mood === 'listen') return <ellipse cx="120" cy="145" rx="4" ry="5" fill={c('lip')} />;
  const d = mood === 'think' ? 'M115 146h10' : mood === 'bug' ? 'M112 146q8-5 16 0' : 'M113 145q7 6 14 0';
  return <path d={d} fill="none" stroke={c('lip')} strokeWidth="3.7" {...ROUND} />;
}

/** `size` is its height. */
export function HoloFace({ mood = 'hi', size, arms = true }: { mood?: HoloMood; size: number; arms?: boolean }) {
  const [x, y, w, h] = arms ? [-22, 8, 284, 222] : [24, 8, 194, 162];
  const out = { stroke: c('ink'), strokeWidth: arms ? 4 : 6, ...ROUND };
  return (
    <svg className="holo-face" width={Math.round((size * w) / h)} height={size} viewBox={`${x} ${y} ${w} ${h}`} aria-hidden="true" focusable="false">
      {arms && (
        <>
          <Puff />
          <Puff flip />
          <Limb d="M86 194Q64 204 58 218" w={17} color="suit" />
          <Hand x={57} y={214} />
          <path d="M94 176h52q12 2 14 16l6 32H74l6-32q2-14 14-16z" fill={c('suit')} {...out} />
          <path d="M74 212h92l3 14H71z" fill={c('green')} {...out} />
          <path d="M120 194v14M96 184l5 24M144 184l-5 24" fill="none" stroke={c('green')} strokeWidth="2.5" {...ROUND} />
        </>
      )}
      <path
        d="M62 128Q44 124 30 104Q46 106 54 98Q36 88 28 66Q46 74 58 72Q48 54 52 34Q64 50 76 52Q76 32 92 14Q96 34 108 42Q118 22 138 12Q134 32 142 42Q158 30 178 30Q168 44 170 56Q188 52 208 60Q192 70 188 82Q202 88 214 100Q196 100 186 104Q188 118 178 128z"
        fill={c('hair')}
        {...out}
      />
      <path d="M64 98Q64 60 120 60Q176 60 176 98V118Q176 144 150 158Q136 166 120 166Q104 166 90 158Q64 144 64 118z" fill={c('skin')} {...out} />
      <g className="holo-eyes">
        <Eye x={93} s={-1} mood={mood} />
        <Eye x={147} s={1} mood={mood} />
      </g>
      <Mouth mood={mood} />
      <g fill={c('blush')} fillOpacity=".5">
        <ellipse cx="79" cy="142" rx="8" ry="4.5" />
        <ellipse cx="161" cy="142" rx="8" ry="4.5" />
      </g>
      <path
        d="M60 112Q58 90 68 74Q74 92 86 100Q84 82 94 68Q100 88 116 96Q114 78 126 66Q130 86 146 98Q146 82 152 70Q160 86 172 92Q172 80 170 72Q182 90 180 112"
        fill="none"
        {...out}
      />
      <path
        d="M62 108Q60 90 68 74Q74 92 86 100Q84 82 94 68Q100 88 116 96Q114 78 126 66Q130 86 146 98Q146 82 152 70Q160 86 172 92Q172 80 170 72Q180 90 178 108L186 80L160 46L120 40L80 46L54 80z"
        fill={c('hair')}
      />
      {arms && <path d="M84 50q-10 8-13 18M118 44q-8 8-9 20M152 50q8 7 9 16" fill="none" stroke={c('hair-shade')} strokeWidth="4" {...ROUND} />}
      <Brow x={93} s={-1} mood={mood} />
      <Brow x={147} s={1} mood={mood} />
      {arms && (
        <>
          <path d="M98 170h44l-6 14h-32z" fill={c('green')} {...out} />
          <circle cx="120" cy="178" r="5" fill={c('light')} stroke={c('ink')} strokeWidth="3" />
          <RaisedHand mood={mood} />
        </>
      )}
    </svg>
  );
}

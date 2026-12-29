/**
 * The hat and its tickets: the app's one picture.
 *
 * It takes the file on the first page and shuffles the tickets while a
 * schedule is being made, so the same object shows what the app is doing.
 */
export function Hat({ mood = 'still', className = '' }: {
  mood?: 'still' | 'eager' | 'busy';
  className?: string;
}) {
  const ticket = (lean: number, wait: number) => ({ '--lean': `${lean}deg`, '--wait': `${wait}s` }) as React.CSSProperties;
  return (
    <svg viewBox="0 0 220 190" aria-hidden className={`hat-${mood} ${className}`}>
      {/* Nothing below the brim shows, however far a ticket moves. */}
      <clipPath id="above-brim"><rect x="0" y="-40" width="220" height="134" /></clipPath>
      <g clipPath="url(#above-brim)">
        <g className="ticket" style={ticket(-5, 0)}>
          <g transform="rotate(-20 72 96)">
            <rect x="50" y="34" width="44" height="78" rx="6" fill="#fff" stroke="#23264d" strokeWidth="3" />
            <path d="M60 50h24M60 60h16" stroke="#23264d" strokeWidth="4" strokeLinecap="round" />
          </g>
        </g>
        <g className="ticket" style={ticket(6, 0.5)}>
          <g transform="rotate(19 148 96)">
            <rect x="126" y="36" width="44" height="78" rx="6" fill="#fff" stroke="#23264d" strokeWidth="3" />
            <path d="M136 52h24M136 62h13" stroke="#e8492f" strokeWidth="4" strokeLinecap="round" />
          </g>
        </g>
        <g className="ticket" style={ticket(2, 0.25)}>
          <g transform="rotate(3 110 90)">
            <rect x="87" y="14" width="46" height="96" rx="6" fill="#0b7a6f" stroke="#23264d" strokeWidth="3" />
            <path d="M99 34l7 7 14-14" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M98 54h24M98 64h14" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
          </g>
        </g>
      </g>
      <g className="hat-body">
        <path d="M54 94h112l-10 78a12 12 0 0 1-12 10H76a12 12 0 0 1-12-10z" className="fill-hat" />
        <path d="M59.500 137h101l-3.500 27H63z" fill="#e8492f" />
        <rect x="22" y="84" width="176" height="20" rx="10" className="fill-hat" />
        <path d="M36 91h104" className="stroke-hat-shine" strokeWidth="3" strokeLinecap="round" />
      </g>
    </svg>
  );
}

/** The small mark beside the name. */
export function HatMark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className}>
      <path d="M9.500 4.500l5-1 1.600 9-5 1z" fill="#fff" stroke="#23264d" />
      <path d="M17.500 3l4.800 1.600-2.400 8.600-4.800-1.600z" fill="#0b7a6f" stroke="#23264d" />
      <path d="M7.500 12h17l-1.900 14.600a2 2 0 0 1-2 1.700h-9.200a2 2 0 0 1-2-1.700z" fill="#23264d" />
      <path d="M8.600 20h14.800l-.500 4H9.100z" fill="#e8492f" />
      <rect x="2.500" y="10.500" width="27" height="4" rx="2" fill="#23264d" />
    </svg>
  );
}

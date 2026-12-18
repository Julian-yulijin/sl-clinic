export function Brand({ patient = false }: { patient?: boolean }) {
  return (
    <div className="brand">
      <svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true">
        <rect width="40" height="40" fill="currentColor" rx="12" />
        <path
          fill="var(--color-accent-ink)"
          d="M18 8h4q2 0 2 2v6h6q2 0 2 2v4q0 2-2 2h-6v4q0 2-2 2h-4l-6 4 1-10h-3q-2 0-2-2v-4q0-2 2-2h6v-6q0-2 2-2Z"
        />
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          d="M15 20h.1M20 20h.1M25 20h.1"
        />
      </svg>
      <strong>手语问诊</strong>
      <span>{patient ? '患者端' : '医护工作台'}</span>
    </div>
  );
}
const shapes = {
  plus: 'M12 5v14M5 12h14',
  play: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM10 8.5l5 3.5-5 3.5z',
  check: 'M4 12l5 5L20 6',
  scan: 'M3 9V5q0-2 2-2h4M15 3h4q2 0 2 2v4M21 15v4q0 2-2 2h-4M9 21H5q-2 0-2-2v-4M3 12h18M9 7v2m6 6v2',
  chat: 'M6 4h12q3 0 3 3v8q0 3-3 3h-7l-6 4v-4q-2 0-2-3V7q0-3 3-3ZM8 9h8m-8 4h5',
  sheet: 'M9 5H6q-2 0-2 2v12q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-3M9 3h6v4H9zM8 14l3 3 5-6',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  shield: 'M12 2 3.5 6v5q0 7 8.5 11 8.5-4 8.5-11V6ZM12 8v5m0 3v.1',
  repeat: 'M4 10a8.5 8.5 0 1 1 1 7M4 4v6h6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9 9a3 3 0 1 1 4.4 2.7Q12 12 12 14m0 3v.1',
};
export function Icon({ name }: { name: keyof typeof shapes }) {
  return (
    <svg
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.85"
      aria-hidden="true"
    >
      <path d={shapes[name]} />
    </svg>
  );
}
export function SignArt() {
  return (
    <svg className="sign-art" aria-hidden="true" viewBox="0 0 440 314" fill="none">
      <ellipse cx="220" cy="167" rx="170" ry="135" fill="var(--mint)" />
      <g stroke="var(--aqua)" strokeWidth="4" strokeLinecap="round">
        <path d="M70 114V81Q70 59 92 59h30m195 0h30q22 0 22 22v33M70 223v30q0 22 22 22h30m195 0h30q22 0 22-22v-30" />
      </g>
      <path fill="var(--shirt)" d="M115 269Q132 151 194 156h43q64-5 80 113c-49 43-147 43-202 0Z" />
      <path
        fill="var(--deep)"
        d="M144 196q13 61 91 94l-38-11-6 21q-46-4-76-31Zm158 72-22 23-23 7 25-92Z"
        opacity=".45"
      />
      <path
        fill="var(--hair)"
        d="M161 136q-12-23-3-49 9-33 44-34c28-17 71 7 70 43 2 36 16 38 1 59q-25 25-55 10l-42-2q-28-5-15-27Z"
      />
      <path fill="var(--skin)" d="M196 121v38l-11 4q35 48 61 0l-15-5 1-37Z" />
      <path fill="var(--blush)" d="M196 127q3 37 35 30v-25Z" />
      <path
        fill="var(--skin)"
        d="M174 107q-15-10-14 6 2 13 16 12 6 25 41 27 29 0 35-35 12-38-27-45-34-6-51 35Z"
      />
      <path fill="var(--hair)" d="M169 92q41-9 43-32c4 16 18 33 49 38l-6-17-45-19-19 7Z" />
      <g stroke="var(--hair)" strokeLinecap="round">
        <path strokeWidth="3" d="M198 107v3m36-3v3M213 134q7 4 13-2" />
        <path strokeWidth="2.5" d="M192 98q6-4 12-1m25 1q6-2 10 2" />
      </g>
      <path
        d="m219 111 3 10-5 1M166 112l5 4"
        strokeWidth="2"
        stroke="var(--blush)"
        strokeLinecap="round"
      />
      <path d="M180 161q38 64 70 0" strokeWidth="5" stroke="var(--deep)" />
      <path
        fill="var(--skin)"
        d="M129 217l-3-33q-14-12-18-25l-8-20q-2-7 5-5l11 18-6-32c-1-7 7-8 8-2l7 27-1-36c1-6 9-6 9 0l1 35 7-29c2-6 10-4 8 3l-7 37q4 3 12-11 6-5 8 1 0 6-12 23l-7 15 6 29Z"
      />
      <path stroke="var(--blush)" strokeWidth="2" d="M142 156q-14 4-13 15m-11-18q6-3 13-1" />
      <path fill="var(--shirt)" d="M119 192l33-7q11 29 16 61c7 41-57 51-56 2Z" />
      <path stroke="var(--deep)" d="m119 198 33-7m6 24 10 34q1 17-9 24" strokeWidth="3" />
      <path
        fill="var(--skin)"
        d="m260 238-24-6c-18 7-38-2-49-10-5-5-1-9 3-7l12 5-19-15c-6-5 0-10 4-7l23 14-21-21c-4-5 2-10 6-6l24 21-13-17c-4-5 2-10 6-6l26 24-2-13q-1-8 6-6l12 24 20 5Z"
      />
      <path fill="var(--shirt)" d="m266 209 39 8c38 9 22 67-18 50l-38-20Z" />
      <path
        d="m265 209-16 38 38 20q26 11 34-11m-48-44-14 37"
        stroke="var(--deep)"
        strokeWidth="3"
      />
      <path
        d="M84 147q-9-11-8-26m15 10-3-14"
        stroke="var(--deep)"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        fill="var(--deep)"
        d="M296 27h58q24 0 24 24v18q0 22-24 22h-39l-25 16 3-17q-19-4-19-24V50q0-23 22-23Z"
      />
      <path
        d="M307 59h.1m18 0h.1m18 0h.1"
        stroke="var(--white)"
        strokeLinecap="round"
        strokeWidth="9"
      />
      <path fill="var(--gold)" d="m60 174 6 15 15 5-15 6-6 15-6-15-15-6 15-5Z" />
      <path stroke="var(--aqua)" strokeWidth="9" strokeLinecap="round" d="M363 153v27m-14-14h28" />
    </svg>
  );
}

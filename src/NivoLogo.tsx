export function NivoMark({ size = 40 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="nivo-mark-bg"
          x1="16"
          y1="8"
          x2="112"
          y2="120"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#05a173" />
          <stop offset="100%" stopColor="#006d4d" />
        </linearGradient>
        <linearGradient
          id="nivo-mark-fold"
          x1="38"
          y1="30"
          x2="90"
          y2="98"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#e6f7f0" />
          <stop offset="100%" stopColor="#9fe6cb" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="124" height="124" rx="30" fill="url(#nivo-mark-bg)" />
      <rect
        x="3"
        y="3"
        width="122"
        height="122"
        rx="29"
        stroke="#ffffff"
        strokeOpacity="0.16"
        strokeWidth="2"
      />
      <path
        d="M34 92V38C34 33.5817 37.5817 30 42 30H44C47.06 30 49.85 31.74 51.18 34.49L51.2 34.53V92C51.2 95.3137 48.5137 98 45.2 98H40C36.6863 98 34 95.3137 34 92Z"
        fill="#ffffff"
      />
      <path
        d="M76.8 36C76.8 32.6863 79.4863 30 82.8 30H88C91.3137 30 94 32.6863 94 36V90C94 94.4183 90.4183 98 86 98H84C80.94 98 78.15 96.26 76.82 93.51L76.8 93.47V36Z"
        fill="#ffffff"
      />
      <path
        d="M38.5 31.2C41.7 29.1 46.1 29.9 48.4 33L89.6 88.2C92.1 91.6 90.4 96.4 86.3 97.6C83.1 98.5 79.6 97.3 77.6 94.6L36.8 39.8C34.4 36.6 35.2 33.3 38.5 31.2Z"
        fill="url(#nivo-mark-fold)"
      />
      <circle cx="99" cy="26" r="5.5" fill="#e6f7f0" />
    </svg>
  );
}

export function NivoWordmark({ size = 44 }: { size?: number }) {
  return (
    <div className="nivo-wordmark" dir="ltr">
      <NivoMark size={size} />
      <div className="nivo-wordmark-text">
        <strong>NIVO</strong>
        <span>POS SYSTEM</span>
      </div>
    </div>
  );
}

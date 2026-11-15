export function BrandLogo({ expandable = false }: { expandable?: boolean }) {
  if (!expandable) {
    return (
      <span className="brand-logo-wrap">
        <svg
          viewBox="60 104 182 246"
          className="brand-logo-svg"
          role="img"
          aria-label="Astrea"
          xmlns="http://www.w3.org/2000/svg"
        >
          <g className="brand-mark">
            <polygon
              points="66,310 129,110 173,110 236,310 188,310 151,190 114,310"
              fill="#F2EEE6"
            />
            <rect x="66" y="338" width="170" height="6" fill="#C9A24B" />
          </g>
        </svg>
      </span>
    );
  }

  return (
    <span className="brand-logo-wrap brand-logo-expandable">
      <svg
        viewBox="56 100 1087 254"
        className="brand-logo-svg"
        role="img"
        aria-label="Astrea"
        xmlns="http://www.w3.org/2000/svg"
      >
        <g className="brand-mark">
          <polygon
            points="66,310 129,110 173,110 236,310 188,310 151,190 114,310"
            fill="#F2EEE6"
          />
          <rect x="66" y="338" width="170" height="6" fill="#C9A24B" />
        </g>

        <g className="brand-letters-extra" fill="#F2EEE6">
          <path
            d="M392,131 H316 a39.5,39.5 0 0 0 0,79 H336 a39.5,39.5 0 0 1 0,79 H261"
            fill="none"
            stroke="#F2EEE6"
            strokeWidth="42"
          />
          <path d="M433,110 H583 V152 H530 V310 H486 V152 H433 Z" />
          <path
            fillRule="evenodd"
            d="M619,110 H707 A70,70 0 0 1 726.73,247.16 L777,310 H727 L681,250 H663 V310 H619 Z M663,152 H707 a28,28 0 0 1 0,56 H663 Z"
          />
          <path d="M813,110 H943 V152 H857 V189 H929 V231 H857 V268 H943 V310 H813 Z" />
          <polygon points="963,310 1026,110 1070,110 1133,310 1085,310 1048,190 1011,310" />
        </g>

        <rect
          className="brand-line-extra"
          x="236"
          y="338"
          width="897"
          height="6"
          fill="#C9A24B"
        />
      </svg>
    </span>
  );
}

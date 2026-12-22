// A simple placeholder card-back design (not final art - just enough to visually distinguish
// face-down cards from face-up ones while the real UI is being built). Returns a complete,
// self-contained SVG string at the same 200x280 card size the rest of the generator uses.
export function buildCardBackSvg() {
  return `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 280" width="200" height="280">
      <rect x="1" y="1" width="198" height="278" rx="14" fill="#123524" stroke="#cfcfcf" stroke-width="2" />
      <rect x="14" y="14" width="172" height="252" rx="8" fill="none" stroke="#c9a35a" stroke-width="3" />
      <rect x="24" y="24" width="152" height="232" rx="4" fill="none" stroke="#c9a35a" stroke-width="1" opacity="0.6" />
    </svg>
  `;
}

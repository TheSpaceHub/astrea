/** The maths and physics behind the numbers. Owner: W6. Plain server component: no 3D here. */
export default function LearnPage() {
  return (
    <div className="prose">
      <h1>How it works</h1>
      <p>
        Stand at a landing site. For the Sun and for Earth we compute two angles: elevation (how
        far above the horizontal) and azimuth (compass direction). The Moon has no atmosphere, so
        the horizon is simply the terrain skyline. A body is visible when its elevation is above
        the skyline in that direction.
      </p>
      <h2>Sections to write</h2>
      <ol>
        <li>Frames: Earth-centred inertial, Moon-fixed, local east-north-up</li>
        <li>From ephemeris to azimuth and elevation</li>
        <li>Terrain skyline from an elevation model</li>
        <li>Why the south pole is special: 1.5° axial tilt, grazing sunlight, libration</li>
        <li>Solar power versus Sun elevation</li>
        <li>Getting there: transfer orbits and the rocket equation</li>
        <li>
          Risk / viability: hard gates (slope &amp; roughness in the accuracy disk, dark gap vs
          battery, Earth outage vs 6&nbsp;h) then weighted margins 30/25/25/20 — see{" "}
          <code>packages/contracts/src/risk.ts</code> and <a href="/risk">/risk</a>
        </li>
      </ol>
    </div>
  );
}

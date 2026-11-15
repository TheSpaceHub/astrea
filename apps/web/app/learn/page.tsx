/** Interactive guide to the math and physics behind Lunar Planner. */
import styles from "./learn.module.css";

export default function LearnPage() {
  return (
    <div className={styles.page} lang="en">
      <header className="learn-header">
        <p className="learn-eyebrow">BEHIND THE SCENES · MATH &amp; PHYSICS GUIDE</p>
        <h1>A guided tour through lunar science</h1>
        <p className="learn-lead">
          Pick a date and a landing site; the app computes where the Sun, Earth, and Moon are, how steep the terrain is, whether mountains block the light, and what trajectory can take you there.
        </p>
      </header>

      <div className="learn-topics-heading">
        <div><h2>Where would you like to start?</h2></div>
      </div>

      {/* =================================================================== */}
      {/* GEOMETRY & LUNAR SKY                                                */}
      {/* =================================================================== */}
      <section className={`${styles.group} ${styles.groupFirst}`} aria-label="Geometry and Lunar Sky">
        <div className={styles.groupHeader}>
          <h3 className={styles.groupTitle}>Geometry &amp; Lunar Sky</h3>
        </div>

        <div className="learn-topic-grid">
          <details id="coordinates" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">01</span>
              <span className="learn-topic-label"><strong>Where is everything?</strong><small>From map coordinates to 3D vectors</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>1. Coordinates and units: where everything is</h2>
              <p className="learn-plain">Every place in the app is described with a few numbers: a latitude, a longitude and a height. The app turns them into 3D points so the Moon, the Sun, the Earth and your landing site all live on the same map.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                A position in space is represented as a vector of three numbers:
                <code>(x, y, z)</code>. The vector points from the origin to the object. Its length
                is the distance: <code>|r| = √(x² + y² + z²)</code>. To add displacements,
                subtract positions, or rotate objects, the app uses vector operations.
              </p>
              <p>The application switches coordinate frames depending on the task:</p>
              <ul>
                <li><strong>ECI J2000:</strong> an Earth-centered frame oriented relative to distant stars; orbital positions are in kilometers and velocities in km/s.</li>
                <li><strong>Moon-fixed:</strong> selenographic latitude and longitude; positive longitude goes east and the reference lunar radius is 1,737.4 km.</li>
                <li><strong>Local ENU:</strong> East, North, and Up, centered at the observer&apos;s site. This describes the horizon and the direction to the Sun or Earth.</li>
                <li><strong>3D scene:</strong> in the orbital view, one unit represents 1,000 km; in the surface view, one unit represents one meter.</li>
              </ul>
              <p>To convert latitude <code>φ</code>, east longitude <code>λ</code>, and height <code>h</code> into a lunar Cartesian point:</p>
              <pre className="learn-formula"><code>r = 1,737.4 km + h / 1,000   (h is in meters)
x = r cos(φ) cos(λ)
y = r cos(φ) sin(λ)
z = r sin(φ)</code></pre>
              <p>
                Input angles are given in degrees, but sine and cosine work in radians. That is why the
                code first computes <code>radians = degrees × π / 180</code>. When drawing the point on
                the local surface, the app expresses it as East-North-Up and then swaps axes so
                &ldquo;up&rdquo; matches Three.js&apos;s vertical axis.
              </p>
              <p>The three perpendicular local directions are built from that latitude and longitude:</p>
              <pre className="learn-formula"><code>Up    = (cosφ cosλ,  cosφ sinλ, sinφ)
East  = (−sinλ,       cosλ,      0)
North = (−sinφ cosλ, −sinφ sinλ, cosφ)</code></pre>
                </div>
              </details>
            </div>
          </details>

          <details id="spherical-footprint" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">02</span>
              <span className="learn-topic-label"><strong>Distances and landing footprints</strong><small>Great-circle math on a 1,737.4 km sphere</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>2. Great-circle distances and landing footprints</h2>
              <p className="learn-plain">The Moon is a ball, so the shortest path between two points curves along its surface. The app uses this to measure real distances between sites and to draw the circle where your lander could touch down.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                On a curved Moon, two points separated by a few kilometers do not obey flat
                Pythagorean geometry over long distances, and one degree of longitude shrinks toward
                the poles. To measure surface distance between two sites <code>(φ₁, λ₁)</code> and
                <code>(φ₂, λ₂)</code>, the mission evaluator uses the spherical <strong>Haversine</strong> formula:
              </p>
              <pre className="learn-formula"><code>h = sin²(Δφ / 2) + cos(φ₁) cos(φ₂) sin²(Δλ / 2)
distance = 2 × R_moon × asin(min(1, √h))   (R_moon = 1,737,400 m)</code></pre>
              <p>
                Conversely, when checking terrain slope around a landing site, the app needs the
                coordinates of the landing footprint edge at radius <code>distM</code> along compass
                bearing <code>b</code> (North = 0°, East = 90°, South = 180°, West = 270°). Using
                angular distance <code>d = distM / R_moon</code>:
              </p>
              <pre className="learn-formula"><code>φ₂ = asin(sin(φ₁) cos(d) + cos(φ₁) sin(d) cos(b))
λ₂ = λ₁ + atan2(sin(b) sin(d) cos(φ₁), cos(d) − sin(φ₁) sin(φ₂))</code></pre>
              <p>
                Near the poles, small steps in meters correspond to large swings in longitude. Using
                exact spherical trigonometry keeps the footprint radius accurate anywhere from the
                equator to Shackleton Crater at 89.5°S.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="phases-eclipses" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">03</span>
              <span className="learn-topic-label"><strong>Apparent sizes, phases, and eclipses</strong><small>How big disks look and when they overlap</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>3. Apparent sizes, phases, and eclipses</h2>
              <p className="learn-plain">A moon phase is simply how much of the sunlit side we can see. The app works out how big and how bright each disk looks, and when one body, like the Earth, slides in front of the Sun and blocks its light.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <h3>Phases: how much of the disk is lit</h3>
              <p>
                If <code>θ</code> is the Sun–Moon–observer phase angle computed from the position vectors,
                the visible illuminated fraction of the Moon is:
              </p>
              <pre className="learn-formula"><code>illuminated fraction = (1 + cos(θ)) / 2</code></pre>
              <p>
                Near 1 we see a full moon; near 0, a new moon; around 0.5, a quarter moon. Phase age is
                estimated as the fraction of a synodic month (29.530589 days) elapsed from the Sun–Moon
                elongation. Earth as seen from the Moon uses the same illumination relation.
              </p>
              <h3>Apparent angular size and eclipses</h3>
              <p>
                The apparent angular radius of a body of physical radius <code>R</code> at distance
                <code>d</code> is <code>α = asin(R / d)</code>. Because the Moon is ~384,400 km away
                and Earth is nearly four times wider than the Moon, Earth spans ~1.9° in the lunar
                sky — roughly four times the apparent width of the Sun (~0.53°).
              </p>
              <p>
                To detect eclipses, the app computes the angular separation <code>d</code> between the
                unit vectors to the Sun and to the occulting body (Earth or Moon), then computes the
                intersection area of two circles of radii <code>r₁</code> and <code>r₂</code> and
                divides by the solar disk area:
              </p>
              <pre className="learn-formula"><code>A = r₁² acos((d² + r₁² − r₂²)/(2dr₁))
  + r₂² acos((d² + r₂² − r₁²)/(2dr₂))
  − ½ √((-d+r₁+r₂)(d+r₁−r₂)(d−r₁+r₂)(d+r₁+r₂))
eclipsed fraction = A / (π r_sun²)</code></pre>
              <p>The result ranges from 0 (no eclipse) to 1 (Sun completely covered).</p>
                </div>
              </details>
            </div>
          </details>

          <details id="local-sky" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">04</span>
              <span className="learn-topic-label"><strong>What is visible from the ground?</strong><small>Direction to the Sun and Earth in local ENU</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>4. Local sky: azimuth, elevation, and disk rise</h2>
              <p className="learn-plain">Standing on the surface, the Sun and the Earth sit in some direction and at some height above the horizon. The app calculates those two angles, so you know whether the Sun is up, whether Earth is in view, and for how long.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                To answer &ldquo;which way is the Sun?&rdquo;, the observer&apos;s position is subtracted
                from the body&apos;s position. The result is projected onto three perpendicular directions:
                East, North, and Up (<code>E</code>, <code>N</code>, and <code>U</code>):
              </p>
              <pre className="learn-formula"><code>distance ρ = √(E² + N² + U²)
elevation = asin(U / ρ)
azimuth = atan2(E, N), normalized to 0°…360°
North = 0° · East = 90° · South = 180° · West = 270°</code></pre>
              <p>
                Elevation tells how many degrees the object is above the horizon. Azimuth gives the
                horizontal compass direction, starting at north and advancing clockwise toward east.
                <code>atan2</code> is used because it resolves all four quadrants unambiguously.
              </p>
              <p>
                Because the Sun and Earth have angular semidiameter <code>α = asin(R / ρ)</code>, the
                lower limb sits at <code>elevation − α</code> and the upper limb starts rising when the
                center&apos;s elevation exceeds <code>−α</code>. In profile lighting, the fraction above
                the horizon is linearly approximated as:
              </p>
              <pre className="learn-formula"><code>fraction above horizon = clamp((elevation + α) / (2α), 0, 1)
local light = fraction above horizon × (1 − eclipsed solar fraction)</code></pre>
              <p>
                Over a stay window, the app evaluates samples at the chosen step interval. In stay
                planning, days are counted inclusively, and 2 to 12 samples produce a phase indicator
                <code>round((mean illumination − 0.5) × 12)</code> for the UI (a phase summary, not
                solar-panel wattage).
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="safety-margins" className={`learn-topic ${styles.topicFull}`}>
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">05</span>
              <span className="learn-topic-label"><strong>Mission safety margins</strong><small>Comparing worst-case streaks against vehicle limits</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>5. Mission safety margins</h2>
              <p className="learn-plain">A site can look great on average and still be risky if one long night or one long radio blackout drains the lander. The app checks the worst stretch of each risk against what your spacecraft can handle and shows how much room is left.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                A site can have plenty of average sunlight and still fail a mission if a single
                continuous shadow lasts longer than the lander&apos;s batteries can survive. That is
                why the mission evaluator measures <strong>worst continuous streaks</strong> across the
                stay window:
              </p>
              <ul>
                <li><strong>Worst terrain slope</strong> inside the landing footprint vs. <code>maxSlopeDeg</code>.</li>
                <li><strong>Longest continuous darkness</strong> (including stay boundaries) vs. <code>maxDarkHours</code>.</li>
                <li><strong>Longest continuous Earth blackout</strong> (no direct line-of-sight) vs. <code>maxNoEarthHours</code>.</li>
              </ul>
              <p>For each constraint, the backend computes a normalized safety margin:</p>
              <pre className="learn-formula"><code>margin = (vehicle limit − worst measured value) / vehicle limit</code></pre>
              <p>
                A positive margin means the spacecraft stays within its envelope; a negative margin
                flags a violation (e.g., <code>NO-GO</code>). Margins near zero trigger <code>CAUTION</code>,
                giving engineers a direct way to see which constraint —slope, power, or comms— is the
                tightest bottleneck.
              </p>
                </div>
              </details>
            </div>
          </details>
        </div>
      </section>

      {/* =================================================================== */}
      {/* TERRAIN, RISK & VEHICLES                                            */}
      {/* =================================================================== */}
      <section className={styles.group} aria-label="Terrain, Risk and Vehicles">
        <div className={styles.groupHeader}>
          <h3 className={styles.groupTitle}>Terrain, Risk &amp; Vehicles</h3>
        </div>

        <div className="learn-topic-grid">
          <details id="terrain" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">06</span>
              <span className="learn-topic-label"><strong>From DEMs to 3D terrain &amp; slopes</strong><small>Curvature drop, derivatives, and PNG slope encoding</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>6. Terrain, curvature, slopes, and PNG gradient maps</h2>
              <p className="learn-plain">Height maps of the Moon are turned into 3D landscapes. From the same data the app measures how steep the ground is, because a lander can only touch down safely on gentle slopes.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                A DEM (Digital Elevation Model) is a grid where each pixel stores a height. For the
                14 prepared landing sites (built from LOLA and 5 m/px LROC NAC DTMs), each mesh vertex
                height is the DEM elevation minus the center elevation of the patch, so the landing
                point sits near height zero.
              </p>
              <p>
                Over a multi-kilometer patch, the Moon&apos;s surface drops away from a flat tangent
                plane. We correct every vertex height with the spherical drop formula:
              </p>
              <pre className="learn-formula"><code>drop ≈ − (East² + North²) / (2 × lunar radius)
vertex height = relative DEM height + drop</code></pre>
              <p>To map equirectangular textures onto local meters:</p>
              <pre className="learn-formula"><code>latitude° ≈ site latitude° + (North / lunar radius in m) × 180/π
longitude° ≈ site longitude° + (East / (lunar radius in m × cos(site latitude))) × 180/π</code></pre>
              <h3>How slope is computed and decoded from a PNG</h3>
              <p>
                Slope measures how fast elevation changes eastward (<code>∂h/∂E</code>) and northward
                (<code>∂h/∂N</code>):
              </p>
              <pre className="learn-formula"><code>slope = atan(√((∂h/∂E)² + (∂h/∂N)²))
slope in degrees = slope in radians × 180 / π</code></pre>
              <p>
                The global slope map encodes both gradient components inside the red and green channels
                of a 4K PNG (<code>moon_slope_4k.png</code>, ~2.7 km/px) with scale factor
                <code>0.8</code>. When the browser checks terrain steepness inside a landing footprint,
                it decodes each pixel back into gradients:
              </p>
              <pre className="learn-formula"><code>ge = ((R − 128) / 127) × 0.8
gn = ((G − 128) / 127) × 0.8
slope° = atan(√(ge² + gn²)) × 180 / π</code></pre>
                </div>
              </details>
            </div>
          </details>

          <details id="horizon-occlusion" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">07</span>
              <span className="learn-topic-label"><strong>Real mountain horizons &amp; grazing light</strong><small>360° terrain raymarching (horizon.bin) and shadows</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>7. Real mountain horizons and grazing-angle lighting</h2>
              <p className="learn-plain">Near the Moon&apos;s poles the Sun barely skims the horizon, so mountains and crater rims can hide it even when it is technically up. The app pre-computes the skyline around each site to know exactly when it is lit or in shadow.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                On the Moon, especially near the South Pole, a crater rim kilometers away can block a
                low Sun even when solar elevation is positive above an ideal sphere. To capture this
                in real time without expensive 3D raytracing on every frame, the pipeline precomputes
                a <strong>horizon elevation map</strong> (<code>horizon.bin</code>) for each site.
              </p>
              <p>
                From each grid cell, rays march outward from 180 m to 18 km across 360° of azimuth
                and record the steepest terrain angle:
              </p>
              <pre className="learn-formula"><code>horizon_el(az) = max_d [ atan2(h(d, az) − h₀ − d² / (2 R_moon), d) ]</code></pre>
              <p>
                Notice the <code>−d² / (2 R_moon)</code> term: lunar curvature lowers distant ridges,
                just like Earth&apos;s curvature hides distant ships. At runtime, the surface shader
                looks up <code>horizon_el</code> at the Sun&apos;s azimuth and compares it to the
                Sun&apos;s elevation (accounting for the solar angular radius):
              </p>
              <pre className="learn-formula"><code>sun_visible = smoothstep(horizon_el − 0.27°, horizon_el + 0.27°, sun_el)</code></pre>
              <p>
                Because the Moon has no atmosphere to scatter light into shadows, unlit regions turn
                pitch-black abruptly. When the Sun grazes between <code>0°</code> and <code>10°</code>,
                the shader boosts baked micro-crater normal relief so subtle surface ripples cast sharp,
                realistic shadows.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="stereographic" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">08</span>
              <span className="learn-topic-label"><strong>Polar stereographic projection</strong><small>Why the Risk Map avoids polar distortion</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>8. Polar stereographic projection in the Risk Map</h2>
              <p className="learn-plain">Flat maps stretch the poles badly. For the south pole, the Risk Map uses a view like looking straight down at the pole, so craters keep their shape and every pixel covers the same distance on the ground.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                A standard equirectangular map (<code>longitude</code> on X, <code>latitude</code> on Y)
                stretches the poles into a giant horizontal line, making craters near 85°S–90°S look
                unrecognizably wide. For the <code>/risk</code> polar survey (covering down to 80°S),
                the app switches to a <strong>South Polar Stereographic</strong> grid in meters.
              </p>
              <p>
                Imagine placing a flat sheet tangent to the Moon&apos;s South Pole and projecting rays
                from the North Pole through the surface onto the sheet. Given planar coordinates
                <code>(x, y)</code> in meters from the South Pole, radial distance is
                <code>ρ = √(x² + y²)</code>, and the inverse projection recovers exact selenographic
                latitude and longitude:
              </p>
              <pre className="learn-formula"><code>ρ = √(x² + y²)
latitude  = 2 × atan(ρ / (2 × R_moon)) − π / 2
longitude = atan2(x, y)</code></pre>
              <p>
                Stereographic projection is <em>conformal</em> (it preserves local angles and crater
                shapes) and keeps pixel spacing uniform in meters across the entire polar cap, which
                is essential for sampling circular landing footprints accurately.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="scores" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">09</span>
              <span className="learn-topic-label"><strong>Site suitability &amp; globe overlays</strong><small>Weighted scores, smoothstep, and synthetic vs. LOLA layers</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>9. Site scoring and 3D map overlays</h2>
              <p className="learn-plain">Each site gets a score from 0 to 100 that mixes sunlight, contact with Earth, slope safety and fuel cost. Higher is better, and the colored layer on the 3D Moon shows the same idea across the whole surface.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                The suitability card combines four 0–100 scores: illumination, direct Earth
                communication, slope safety, and velocity cost (Δv). With default weights —30, 25,
                30, and 15— it computes a weighted average:
              </p>
              <pre className="learn-formula"><code>suitability = Σ(scoreᵢ × weightᵢ) / Σ(weights)
risk = 1 − suitability / 100</code></pre>
              <p>
                Totals of 80+ are low risk; 60–79, moderate; below 60, high. Component updates work
                like this:
              </p>
              <ul>
                <li><strong>Sun:</strong> 8 stay samples averaged and blended: <code>0.55 × base + 0.45 × Sun%</code>.</li>
                <li><strong>Earth:</strong> visible-Earth fraction blended 50/50 with base.</li>
                <li><strong>Slope:</strong> adjusted by <code>(maxSlope − 12°) × 1.5 × max(0.25, (100 − base) / 30)</code>.</li>
                <li><strong>Δv:</strong> subtracts <code>25 × Δv penalty</code> relative to 384,400 km distance.</li>
                <li><strong>Long stay:</strong> stays over 14 days at non-polar sites subtract <code>2.2 pts/extra day</code> (capped at 28).</li>
              </ul>
              <h3>The 3D globe risk layer</h3>
              <p>
                The colored 3D globe overlay combines normalized slope, Earth visibility, and
                illumination using cubic <code>smoothstep(x) = t²(3 − 2t)</code> transitions so limb
                terminators fade smoothly:
              </p>
              <pre className="learn-formula"><code>pixel risk = clamp(0.38 × slope + 0.32 × (1 − Earth_vis) + 0.30 × (1 − illum), 0.05, 0.96)
S = smoothstep(site·subsolar dot, −0.05, 0.28)
illum = clamp(S × (1 − 0.18 slope − 0.32 max(0, dark_pocket)) + 0.05 × polar_factor, 0.04, 0.98)</code></pre>
              <p>
                When LOLA gradients are absent, slope falls back to a procedural pattern; the globe&apos;s
                &ldquo;elevation&rdquo; color ramp is likewise a synthetic visual composition, whereas
                the dedicated slope texture and site terrains use real LOLA/NAC data.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="vehicle" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">10</span>
              <span className="learn-topic-label"><strong>Propellant, Tsiolkovsky &amp; TWR</strong><small>How much fuel a spacecraft needs for Δv</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>10. Propellant and vehicle capacity</h2>
              <p className="learn-plain">The more speed change a mission needs, the much more fuel it takes: that is the rocket equation. The app uses it to check whether your spacecraft carries enough propellant and has enough thrust to lift off.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                Required propellant is estimated with the ideal Tsiolkovsky rocket equation. Specific
                impulse <code>Isp</code> measures engine efficiency and <code>g₀</code> (9.80665 m/s²)
                is standard gravity. Their product is the effective exhaust velocity:
              </p>
              <pre className="learn-formula"><code>ve = Isp × g₀
m₀ / mf = exp(Δv / ve)
propellant used = m₀ − mf
max Δv = ve × ln(m₀ / dry mass)</code></pre>
              <p>
                <code>m₀</code> is initial mass (dry mass + payload + propellant) and <code>mf</code> is
                mass after burn. Because propellant appears inside an exponential, each extra km/s of
                Δv demands exponentially more fuel. The feasibility check compares required fuel and Δv
                against the selected spacecraft&apos;s limits (omitting reserves and boil-off).
              </p>
              <p>
                In the vehicle selector, liftoff thrust-to-weight ratio is
                <code>TWR = thrust / (mass × g₀)</code> (must exceed 1 to lift off vertically), initial
                net acceleration is <code>a = thrust / mass − g₀</code>, and lunar payload margin
                subtracts any added mass above nominal from the reference payload capacity.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="launch-windows" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">11</span>
              <span className="learn-topic-label"><strong>Earth launch windows &amp; azimuth</strong><small>Rotating launchpad, orbital plane, and departure timing</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>11. Launch windows from Earth</h2>
              <p className="learn-plain">The Earth spins, so a launch pad only lines up with the Moon&apos;s path at certain moments. The app finds those launch windows and the direction to fly, to save as much fuel as possible.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                To reach the Moon efficiently without an expensive plane-change burn in orbit, the
                rocket waits until Earth&apos;s rotation carries the launchpad into (or near) the Moon&apos;s
                orbital plane. First, the app computes the pad&apos;s inertial position in ECI using
                Earth&apos;s oblate ellipsoid (<code>f = 1/298.257</code>) rotated by Greenwich Mean
                Sidereal Time (<code>GMST</code>).
              </p>
              <p>
                Next, it constructs the prograde orbital plane passing through Earth&apos;s center, the
                launchpad unit vector <code>site_u</code>, and the Moon&apos;s direction
                <code>moon_u</code> via the cross product:
              </p>
              <pre className="learn-formula"><code>n = normalize(site_u × moon_u)   (flipped if n_z &lt; 0 for prograde)
vel = n × site_u
launch azimuth = atan2(vel · east, vel · north) mod 360°
inclination    = acos(n_z)</code></pre>
              <p>
                From the parking orbit altitude <code>h_park</code> and lunar distance, vis-viva gives
                the initial estimate for the translunar injection burn, and the calendar ranks candidate
                departure minutes by plane alignment and Δv cost.
              </p>
                </div>
              </details>
            </div>
          </details>
        </div>
      </section>

      {/* =================================================================== */}
      {/* ASTRODYNAMICS & 3D ENGINE                                           */}
      {/* =================================================================== */}
      <section className={styles.group} aria-label="Astrodynamics and 3D Engine">
        <div className={styles.groupHeader}>
          <h3 className={styles.groupTitle}>Astrodynamics &amp; 3D Engine</h3>
        </div>

        <div className="learn-topic-grid">
          <details id="ephemeris-libration" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">12</span>
              <span className="learn-topic-label"><strong>Orbits, DE440 ephemerides &amp; libration</strong><small>Periodic lunar series vs. JPL numerical ephemeris</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>12. Analytical orbits, DE440 ephemerides, and libration</h2>
              <p className="learn-plain">To know where the Moon and Sun are on any date, the app uses fast formulas for quick previews and NASA&apos;s JPL ephemeris, a high-precision table of positions, when it needs accuracy. They also explain why we see slightly different parts of the Moon over time.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                For fast client-side previews, the app measures days since <strong>J2000</strong>
                (2000-01-01 12:00 UTC) and evaluates truncated Fourier/periodic series for the Moon&apos;s
                ecliptic longitude <code>λ</code>, latitude <code>β</code>, and distance <code>r</code>:
              </p>
              <pre className="learn-formula"><code>L = 218.3164477° + 13.17639648° × d   (mean longitude)
M = 134.9633964° + 13.06499295° × d   (lunar mean anomaly)
F =  93.2720950° + 13.22935024° × d   (argument of latitude)
D = 297.8501921° + 12.19074912° × d   (mean elongation)

λ_Moon = L + 6.289 sin(M) + 1.274 sin(2D−M) + 0.658 sin(2D) + 0.214 sin(2M) − 0.186 sin(M_Sun) − 0.114 sin(2F)
β_Moon = 5.128 sin(F) + 0.281 sin(M+F) + 0.278 sin(M−F) + 0.173 sin(2D−F)
r_Moon = 385,000.56 − 20,905.36 cos(M) − 3,699.11 cos(2D−M) − 2,955.97 cos(2D) − 569.93 cos(2M)  [km]</code></pre>
              <p>
                For the Sun, it applies the equation of center:
                <code>λ_Sun = 280.459° + 0.98564736°d + 1.915° sin(g) + 0.02° sin(2g)</code> and
                <code>r_Sun = (1.00014 − 0.01671 cos(g) − 0.00014 cos(2g)) × 149,597,870.7 km</code>.
              </p>
              <p>
                For trajectory solving on the backend, the app upgrades to <strong>JPL DE440</strong>
                chebyshev-interpolated ephemerides whenever the date falls inside the loaded kernel
                coverage. Rotating the Moon&apos;s body frame (including its 1.543° axial tilt) lets
                us locate the <em>subsolar</em> and <em>sub-Earth</em> points; the elliptical orbit
                and tilt together cause the apparent wobble known as <strong>optical libration</strong>.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="three-body" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">13</span>
              <span className="learn-topic-label"><strong>Transit physics: vis-viva to 3-body gravity</strong><small>Why the indirect lunar term appears in Earth-centered ECI</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>13. Transit physics: from vis-viva to 3 bodies</h2>
              <p className="learn-plain">Getting to the Moon is not only about Earth&apos;s gravity: the Moon pulls on the spacecraft too. The simulation includes both pulls at once, so the path to the Moon is realistic and not a simple ellipse.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                A first estimate for leaving a circular parking orbit uses the two-body
                <strong>vis-viva</strong> equation:
              </p>
              <pre className="learn-formula"><code>v_circular = √(μ_E / r)
v² = μ_E × (2 / r − 1 / a)
departure Δv ≈ v_transfer(perigee) − v_circular</code></pre>
              <p>
                Once the spacecraft approaches the Moon (~66,100 km Hill/SOI region), Earth&apos;s
                two-body ellipse breaks down. The trajectory solver integrates the restricted
                three-body equations of motion in an Earth-centered frame:
              </p>
              <pre className="learn-formula"><code>a = −μ_E r / |r|³ + μ_L [ (r_L − r) / |r_L − r|³ − r_L / |r_L|³ ]</code></pre>
              <p>
                Here <code>r</code> is the spacecraft&apos;s position and <code>r_L</code> is the
                Moon&apos;s position. Why does the extra <strong>indirect term</strong>
                <code>−r_L / |r_L|³</code> appear? Because our coordinate origin is attached to Earth,
                and Earth itself is accelerating toward the Moon under lunar gravity! Subtracting
                Earth&apos;s acceleration keeps the relative trajectory physically exact.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="numerical-solver" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">14</span>
              <span className="learn-topic-label"><strong>Numerical solver: RK45, Newton &amp; Hermite</strong><small>Adaptive integration, targeting perilune, and powered descent</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>14. How the computer solves the full 5-leg trajectory</h2>
              <p className="learn-plain">The computer calculates the trajectory step by step, taking smaller steps where gravity changes fast. It then adjusts the departure burn until the spacecraft ends up orbiting about 100 km above the Moon, and plans the final descent.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                The planner builds five connected legs: Earth ascent, parking-orbit coast, Earth–Moon
                transfer, ~100 km circular lunar orbit, and powered descent. Each numerical step uses a
                specialized algorithm:
              </p>
              <ul>
                <li><strong>Dormand–Prince 4/5 (RK45):</strong> integrates acceleration over time by comparing a 4th-order and 5th-order estimate at each step, automatically shrinking the step size near Earth and the Moon where gravity changes fast, and lengthening it in cislunar space.</li>
                <li><strong>Adaptive curve sampling (<code>_adaptive_times</code>):</strong> places dense output points near Earth departure and lunar arrival, and sparse points in deep space so the 3D spline stays smooth without bloating JSON payloads.</li>
                <li><strong>Newton shooting method:</strong> adjusts three controls —departure Δv magnitude, orbital plane tilt, and burn timing— using finite-difference Jacobians until lunar closest approach (perilune) hits the target ~100 km altitude.</li>
                <li><strong>Bisection for Powered Descent Initiation (<code>_find_pdi</code>):</strong> propagates the circular lunar orbit at <code>ω = √(μ_L / r³)</code>, samples candidate passes, and refines the exact descent start time via bisection.</li>
                <li><strong>Cubic Hermite descent (<code>polar_path</code>):</strong> connects orbital position/velocity <code>(r₀, v₀)</code> to landing site position/velocity <code>(r_f, v_f)</code> with <code>C¹</code> continuity; braking Δv is estimated from its second derivative.</li>
              </ul>
              <p>
                The solver&apos;s reported Δv sums translunar injection, lunar orbit insertion
                (<code>√(μ_L/r)</code>), and descent braking; the drawn Earth ascent leg is excluded
                from that orbital Δv budget.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="rendering" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">15</span>
              <span className="learn-topic-label"><strong>3D rendering, quaternions &amp; Gaia stars</strong><small>Slerp, Pogson magnitude law, and linear color space</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>15. How the 3D scene is rendered</h2>
              <p className="learn-plain">The 3D scene places the real positions of the Moon, Earth, Sun and stars on screen. Smooth rotations keep camera movement fluid, and star brightness follows the same scale astronomers use.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                The 3D engine converts astronomical vectors into camera and spacecraft transforms using
                axis swaps, scaling, and <strong>unit quaternions</strong>
                <code>q = (w, x, y, z)</code>. Between orbital samples, directions and attitudes are
                interpolated with <em>slerp</em> (spherical linear interpolation along the shortest arc
                on the 4D unit hypersphere), keeping playback smooth without distorting speed.
              </p>
              <p>
                The starfield renders real entries from the <strong>Gaia catalog</strong> on a finite
                celestial dome (so stellar directions stay fixed regardless of camera translation). Each
                star&apos;s brightness follows Pogson&apos;s logarithmic magnitude law:
              </p>
              <pre className="learn-formula"><code>relative brightness ∝ 10^(−0.4 × (m − 1))</code></pre>
              <p>
                Every step of 5 magnitudes changes brightness by a factor of 100. Star colors are
                converted from sRGB to linear light before shader blending. By contrast, the Milky Way
                band (procedural noise along the galactic plane) and distant galaxy sprites are artistic
                enhancements rather than photometric reconstructions.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="gyro" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">16</span>
              <span className="learn-topic-label"><strong>Phone gyroscope, touch &amp; gimbal lock</strong><small>Quaternion orientation fusion and pitch clamping</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>16. Gyroscope, touch controls, and gimbal lock</h2>
              <p className="learn-plain">On a phone you can look around the Moon by moving the device. The app reads the motion sensors and turns them into a camera rotation that stays smooth even when you look straight up or down. Without sensors, you can drag with your finger or mouse.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                On mobile devices, the browser fuses accelerometer, magnetometer, and gyroscope data
                into Euler angles <code>(alpha, beta, gamma)</code>. Euler angles alone suffer from
                <strong>gimbal lock</strong> when pitching straight up or down, where two rotation axes
                align and lose a degree of freedom.
              </p>
              <p>
                To avoid gimbal lock, the surface viewer converts device angles into a unit quaternion
                <code>q</code>, corrects for screen orientation and back-facing camera alignment, and
                measures rotation relative to the starting pose:
              </p>
              <pre className="learn-formula"><code>relative rotation = inverse(q_reference) × q_current</code></pre>
              <p>
                This places the initial framing straight ahead at an eye height of 1.7 m. Sensor access
                requires HTTPS and explicit permission on iOS. Without a gyroscope, pointer or touch
                drag updates yaw and pitch directly, clamping pitch to <code>±1.5 rad</code> (~±86°) so
                the camera never flips upside down:
              </p>
              <pre className="learn-formula"><code>new yaw   = previous yaw − 0.004 × Δx_pixels
new pitch = clamp(previous pitch − 0.004 × Δy_pixels, −1.5, +1.5) rad</code></pre>
                </div>
              </details>
            </div>
          </details>

          <details id="limits" className={`learn-topic ${styles.topicFull}`}>
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">17</span>
              <span className="learn-topic-label"><strong>Measured data vs. approximations</strong><small>What comes from NASA/ESA data and what is modeled</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>17. Measured data vs. approximation</h2>
              <p className="learn-plain">This is a planning and learning tool, not flight software. Some parts use real NASA and ESA data, others are simplified models or visual effects. The table shows which is which.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <div className="learn-table-wrap">
                <table className="learn-table">
                  <thead><tr><th>Subsystem</th><th>What it uses or computes</th><th>Limit worth knowing</th></tr></thead>
                  <tbody>
                    <tr><td>Lunar globe</td><td>Color mosaic and 4K LOLA slope/gradient PNG (2.7 km/px).</td><td>Shades relief visually and screens coarse slopes; not a meter-scale landing survey.</td></tr>
                    <tr><td>14 site terrains</td><td>5 m/px LROC NAC / LOLA DEMs, spherical drop, and precomputed <code>horizon.bin</code>.</td><td>Curvature uses a local parabolic drop; horizons precomputed over 180 m–18 km.</td></tr>
                    <tr><td>Phases &amp; local sky</td><td>Analytical periodic series and ENU projections.</td><td>Designed as a fast analytical model; scoring sky checks use an ideal horizon.</td></tr>
                    <tr><td>Trajectory</td><td>JPL DE440 ephemerides, RK45 3-body integrator, Newton shooting, and Hermite descent.</td><td>Planning trajectory; excludes atmospheric drag, finite burns, and guidance/GNC loops.</td></tr>
                    <tr><td>Risk &amp; site scores</td><td>Polar stereographic grid, stay streak margins, weighted suitability, and smoothstep overlays.</td><td>Base profiles and placeholder raster cells are demo indices, not flight certification.</td></tr>
                    <tr><td>Deep sky</td><td>Real Gaia star directions, magnitudes, and sRGB colors; procedural Milky Way.</td><td>Nebulosity and sprite galaxies are artistic enhancements for visual context.</td></tr>
                  </tbody>
                </table>
              </div>
              <p className="learn-closing">
                The practical rule of thumb is to separate <strong>position</strong> (where an object is),
                <strong> geometry</strong> (its angles or relief), <strong>index</strong> (how options
                are compared), and <strong>rendering</strong> (how it is painted on screen). That way
                you can explore a cinematic lunar mission without mistaking a visual effect for a
                navigation measurement.
              </p>
                </div>
              </details>
            </div>
          </details>
        </div>
      </section>
    </div>
  );
}

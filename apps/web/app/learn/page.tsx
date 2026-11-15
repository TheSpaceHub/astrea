/** Interactive guide to the math and physics behind Lunar Planner. */
import katex from "katex";
import "katex/dist/katex.min.css";
import styles from "./learn.module.css";

function MathBlock({ tex }: { tex: string }) {
  const html = katex.renderToString(tex, { displayMode: true, throwOnError: false });
  return <div className="learn-formula" dangerouslySetInnerHTML={{ __html: html }} />;
}

function MathInline({ tex }: { tex: string }) {
  const html = katex.renderToString(tex, { displayMode: false, throwOnError: false });
  return <span className="learn-math-inline" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default function LearnPage() {
  return (
    <>
      <div className={styles.galaxyBg} aria-hidden="true" />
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
                A position in space is represented as a vector of three numbers:{" "}
                <MathInline tex="(x, y, z)" />. The vector points from the origin to the object. Its length
                is the distance: <MathInline tex="\lVert \mathbf{r} \rVert = \sqrt{x^2 + y^2 + z^2}" />. To add displacements,
                subtract positions, or rotate objects, the app uses vector operations.
              </p>
              <p>The application switches coordinate frames depending on the task:</p>
              <ul>
                <li><strong>ECI J2000:</strong> an Earth-centered frame oriented relative to distant stars; orbital positions are in kilometers and velocities in km/s.</li>
                <li><strong>Moon-fixed:</strong> selenographic latitude and longitude; positive longitude goes east and the reference lunar radius is 1,737.4 km.</li>
                <li><strong>Local ENU:</strong> East, North, and Up, centered at the observer&apos;s site. This describes the horizon and the direction to the Sun or Earth.</li>
                <li><strong>3D scene:</strong> in the orbital view, one unit represents 1,000 km; in the surface view, one unit represents one meter.</li>
              </ul>
              <p>To convert latitude <MathInline tex="\varphi" />, east longitude <MathInline tex="\lambda" />, and height <MathInline tex="h" /> into a lunar Cartesian point:</p>
              <MathBlock tex={String.raw`\begin{aligned}
r &= 1{,}737.4\text{ km} + \frac{h}{1{,}000} \quad (h\text{ in meters}) \\
x &= r \cos(\varphi)\cos(\lambda) \\
y &= r \cos(\varphi)\sin(\lambda) \\
z &= r \sin(\varphi)
\end{aligned}`} />
              <p>
                Input angles are given in degrees, but sine and cosine work in radians. That is why the
                code first computes <MathInline tex="\text{rad} = \text{deg} \times \frac{\pi}{180}" />. When drawing the point on
                the local surface, the app expresses it as East-North-Up and then swaps axes so
                &ldquo;up&rdquo; matches Three.js&apos;s vertical axis.
              </p>
              <p>The three perpendicular local directions are built from that latitude and longitude:</p>
              <MathBlock tex={String.raw`\begin{aligned}
\mathbf{Up}    &= (\cos\varphi\cos\lambda,\; \cos\varphi\sin\lambda,\; \sin\varphi) \\
\mathbf{East}  &= (-\sin\lambda,\; \cos\lambda,\; 0) \\
\mathbf{North} &= (-\sin\varphi\cos\lambda,\; -\sin\varphi\sin\lambda,\; \cos\varphi)
\end{aligned}`} />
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
                the poles. To measure surface distance between two sites <MathInline tex="(\varphi_1, \lambda_1)" /> and{" "}
                <MathInline tex="(\varphi_2, \lambda_2)" />, the mission evaluator uses the spherical <strong>Haversine</strong> formula:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
h &= \sin^2\!\left(\frac{\Delta\varphi}{2}\right) + \cos(\varphi_1)\cos(\varphi_2)\sin^2\!\left(\frac{\Delta\lambda}{2}\right) \\
d_{\text{surface}} &= 2 R_{\text{moon}} \arcsin\!\left(\min(1, \sqrt{h})\right) \quad (R_{\text{moon}} = 1{,}737{,}400\text{ m})
\end{aligned}`} />
              <p>
                Conversely, when checking terrain slope around a landing site, the app needs the
                coordinates of the landing footprint edge at radius <code>distM</code> along compass
                bearing <MathInline tex="b" /> (North = 0°, East = 90°, South = 180°, West = 270°). Using
                angular distance <MathInline tex="d = \text{distM} / R_{\text{moon}}" />:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\varphi_2 &= \arcsin\!\big(\sin(\varphi_1)\cos(d) + \cos(\varphi_1)\sin(d)\cos(b)\big) \\
\lambda_2 &= \lambda_1 + \operatorname{atan2}\!\big(\sin(b)\sin(d)\cos(\varphi_1),\; \cos(d) - \sin(\varphi_1)\sin(\varphi_2)\big)
\end{aligned}`} />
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
                If <MathInline tex="\theta" /> is the Sun–Moon–observer phase angle computed from the position vectors,
                the visible illuminated fraction of the Moon is:
              </p>
              <MathBlock tex={String.raw`f_{\text{lit}} = \frac{1 + \cos(\theta)}{2}`} />
              <p>
                Near 1 we see a full moon; near 0, a new moon; around 0.5, a quarter moon. Phase age is
                estimated as the fraction of a synodic month (29.530589 days) elapsed from the Sun–Moon
                elongation. Earth as seen from the Moon uses the same illumination relation.
              </p>
              <h3>Apparent angular size and eclipses</h3>
              <p>
                The apparent angular radius of a body of physical radius <MathInline tex="R" /> at distance{" "}
                <MathInline tex="d" /> is <MathInline tex="\alpha = \arcsin(R / d)" />. Because the Moon is ~384,400 km away
                and Earth is nearly four times wider than the Moon, Earth spans ~1.9° in the lunar
                sky — roughly four times the apparent width of the Sun (~0.53°).
              </p>
              <p>
                To detect eclipses, the app computes the angular separation <MathInline tex="d" /> between the
                unit vectors to the Sun and to the occulting body (Earth or Moon), then computes the
                intersection area of two circles of radii <MathInline tex="r_1" /> and <MathInline tex="r_2" /> and
                divides by the solar disk area:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
A &= r_1^2 \arccos\!\left(\frac{d^2 + r_1^2 - r_2^2}{2 d r_1}\right)
   + r_2^2 \arccos\!\left(\frac{d^2 + r_2^2 - r_1^2}{2 d r_2}\right) \\
  &\quad - \frac{1}{2}\sqrt{(-d + r_1 + r_2)(d + r_1 - r_2)(d - r_1 + r_2)(d + r_1 + r_2)} \\
f_{\text{eclipsed}} &= \frac{A}{\pi r_{\text{sun}}^2}
\end{aligned}`} />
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
                East, North, and Up (<MathInline tex="E" />, <MathInline tex="N" />, and <MathInline tex="U" />):
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\rho &= \sqrt{E^2 + N^2 + U^2} \\
\text{elevation} &= \arcsin\!\left(\frac{U}{\rho}\right) \\
\text{azimuth} &= \operatorname{atan2}(E, N) \bmod 360^\circ \quad (\text{N}=0^\circ,\; \text{E}=90^\circ,\; \text{S}=180^\circ,\; \text{W}=270^\circ)
\end{aligned}`} />
              <p>
                Elevation tells how many degrees the object is above the horizon. Azimuth gives the
                horizontal compass direction, starting at north and advancing clockwise toward east.
                <code>atan2</code> is used because it resolves all four quadrants unambiguously.
              </p>
              <p>
                Because the Sun and Earth have angular semidiameter <MathInline tex="\alpha = \arcsin(R / \rho)" />, the
                lower limb sits at <MathInline tex="\text{elevation} - \alpha" /> and the upper limb starts rising when the
                center&apos;s elevation exceeds <MathInline tex="-\alpha" />. In profile lighting, the fraction above
                the horizon is linearly approximated as:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
f_{\text{above}} &= \operatorname{clamp}\!\left(\frac{\text{elevation} + \alpha}{2\alpha},\; 0,\; 1\right) \\
L_{\text{local}} &= f_{\text{above}} \cdot \big(1 - f_{\text{eclipsed}}\big)
\end{aligned}`} />
              <p>
                Over a stay window, the app evaluates samples at the chosen step interval. In stay
                planning, days are counted inclusively, and 2 to 12 samples produce a phase indicator{" "}
                <MathInline tex="\operatorname{round}\big((\bar{I} - 0.5) \times 12\big)" /> for the UI (a phase summary, not
                solar-panel wattage).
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
              <span className="learn-topic-number">01</span>
              <span className="learn-topic-label"><strong>From DEMs to 3D terrain &amp; slopes</strong><small>Curvature drop, derivatives, and PNG slope encoding</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>1. Terrain, curvature, slopes, and PNG gradient maps</h2>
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
              <MathBlock tex={String.raw`\begin{aligned}
\text{drop} &\approx -\frac{E^2 + N^2}{2 R_{\text{moon}}} \\
h_{\text{vertex}} &= \Delta h_{\text{DEM}} + \text{drop}
\end{aligned}`} />
              <p>To map equirectangular textures onto local meters:</p>
              <MathBlock tex={String.raw`\begin{aligned}
\varphi^\circ &\approx \varphi_{\text{site}}^\circ + \frac{N}{R_{\text{moon}}} \cdot \frac{180}{\pi} \\
\lambda^\circ &\approx \lambda_{\text{site}}^\circ + \frac{E}{R_{\text{moon}} \cos(\varphi_{\text{site}})} \cdot \frac{180}{\pi}
\end{aligned}`} />
              <h3>How slope is computed and decoded from a PNG</h3>
              <p>
                Slope measures how fast elevation changes eastward (<MathInline tex="\partial h / \partial E" />) and northward{" "}
                (<MathInline tex="\partial h / \partial N" />):
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\text{slope}_{\text{rad}} &= \arctan\!\left(\sqrt{\left(\frac{\partial h}{\partial E}\right)^2 + \left(\frac{\partial h}{\partial N}\right)^2}\right) \\
\text{slope}^\circ &= \text{slope}_{\text{rad}} \cdot \frac{180}{\pi}
\end{aligned}`} />
              <p>
                The global slope map encodes both gradient components inside the red and green channels
                of a 4K PNG (<code>moon_slope_4k.png</code>, ~2.7 km/px) with scale factor{" "}
                <code>0.8</code>. When the browser checks terrain steepness inside a landing footprint,
                it decodes each pixel back into gradients:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
g_E &= \frac{R - 128}{127} \times 0.8, \qquad
g_N = \frac{G - 128}{127} \times 0.8 \\
\text{slope}^\circ &= \arctan\!\left(\sqrt{g_E^2 + g_N^2}\right) \cdot \frac{180}{\pi}
\end{aligned}`} />
                </div>
              </details>
            </div>
          </details>

          <details id="viability-params" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">02</span>
              <span className="learn-topic-label"><strong>Site viability: Sun, comms, slope &amp; roughness</strong><small>The four environmental metrics evaluated at every site</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>2. Site viability: sunlight, comms, slope, and roughness</h2>
              <p className="learn-plain">To know whether a landing site is safe and useful, the app checks four things: how long the Sun disappears, how long Earth is out of sight, how steep the ground is, and how bumpy the surface is.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                Every candidate landing site is evaluated across four physical dimensions during the
                chosen stay window:
              </p>
              <ul>
                <li><strong>Sunlight (power):</strong> measures both average solar illumination and the <strong>longest continuous darkness gap</strong> (<code>maxDarkGapHours</code>), which determines whether solar-powered landers can keep batteries charged and electronics warm.</li>
                <li><strong>Comms (Earth visibility):</strong> measures direct line-of-sight to Earth and the <strong>longest continuous radio blackout</strong> (<code>maxNoEarthGapHours</code>) when Earth dips below the local horizon or is blocked by terrain.</li>
                <li><strong>Slope:</strong> measures the steepest terrain tilt inside the landing circle (<code>slopeWorstDeg</code>) from local elevation gradients, because excessive tilt risks tipping the lander on touchdown.</li>
                <li><strong>Roughness:</strong> measures small-scale surface unevenness (<code>roughnessWorstM</code>), defined as the root-mean-square (RMS) height variation around the local best-fit plane in meters:</li>
              </ul>
              <MathBlock tex={String.raw`\text{roughness}_{\text{RMS}} = \sqrt{\frac{1}{N} \sum_{k=1}^{N} \left(h_k - h_{\text{plane}}(E_k, N_k)\right)^2}`} />
              <p>
                Sunlight and comms vary with the date and lunar libration, while slope and roughness
                are fixed properties of the terrain around the target coordinates.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="lander-feasibility" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">03</span>
              <span className="learn-topic-label"><strong>Lander limits &amp; landing feasibility</strong><small>How spacecraft tolerances turn site metrics into a viability score</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>3. Lander limits and landing feasibility</h2>
              <p className="learn-plain">A site is only viable if your specific lander can survive it. The app compares the site&apos;s worst conditions against your spacecraft&apos;s limits—like max tilt, ground bumps, battery life, and landing precision—to calculate whether a touchdown is feasible.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                Each spacecraft profile defines five engineering limits that directly govern landing
                feasibility at a site:
              </p>
              <ul>
                <li><code>maxLandingSlopeDeg</code> — steepest terrain angle the lander legs can tolerate (default 15°).</li>
                <li><code>maxRoughnessM</code> — maximum RMS surface bumpiness the lander can clear (default 0.5 m).</li>
                <li><code>batteryAutonomyHours</code> — maximum continuous darkness the batteries can survive (default 72 h).</li>
                <li><code>maxCommsOutageHours</code> — longest acceptable Earth radio blackout (default 6 h).</li>
                <li><code>landingAccuracyM</code> — dispersion radius around the target where worst-case slope and roughness are sampled (default 100 m).</li>
              </ul>
              <p>
                First, the evaluator runs a <strong>hard gate check</strong>: if any worst-case site
                measurement <MathInline tex="w_i" /> exceeds the lander&apos;s limit <MathInline tex="L_i" />, that gate fails and the site is
                marked unsuitable (<MathInline tex="\text{viability} = 0" />). If all four gates pass,
                each factor receives a 0–100 margin score:
              </p>
              <MathBlock tex={String.raw`\text{score}_i = \operatorname{clamp}\!\left(\left(1 - \frac{w_i}{L_i}\right) \times 100,\; 0,\; 100\right)`} />
              <p>
                The four factor scores are combined with a <strong>weighted geometric mean</strong> (with
                equal default weights <MathInline tex="w_i = 0.25" />), so a tight bottleneck in any single
                constraint pulls down the overall viability rather than being masked by the other three:
              </p>
              <MathBlock tex={String.raw`\text{viability} = 100 \exp\!\left(\frac{\sum_i w_i \ln(\text{score}_i / 100)}{\sum_i w_i}\right), \qquad \text{risk} = 100 - \text{viability}`} />
                </div>
              </details>
            </div>
          </details>

          <details id="scores" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">04</span>
              <span className="learn-topic-label"><strong>Global suitability score &amp; globe overlays</strong><small>Weighted global calculation, smoothstep, and 3D map layers</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>4. Global suitability score and 3D map overlays</h2>
              <p className="learn-plain">Each site gets a global score from 0 to 100 that blends sunlight, contact with Earth, slope safety, and fuel cost using fixed weights. Higher is better, and the colored layer on the 3D Moon shows the same idea across the whole surface.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                The global suitability card combines four 0–100 scores: illumination, direct Earth
                communication, slope safety, and velocity cost (<MathInline tex="\Delta v" />). With default weights —30, 25,
                30, and 15— it computes a weighted average:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\text{suitability} &= \frac{\sum_i (\text{score}_i \cdot w_i)}{\sum_i w_i} \\
\text{risk} &= 1 - \frac{\text{suitability}}{100}
\end{aligned}`} />
              <p>
                Totals of 80+ are low risk; 60–79, moderate; below 60, high. Component updates work
                like this:
              </p>
              <ul>
                <li><strong>Sun:</strong> 8 stay samples averaged and blended: <MathInline tex="0.55 \times \text{base} + 0.45 \times \text{Sun}\%" />.</li>
                <li><strong>Earth:</strong> visible-Earth fraction blended 50/50 with base.</li>
                <li><strong>Slope:</strong> adjusted by <MathInline tex="(\text{maxSlope} - 12^\circ) \times 1.5 \times \max\!\big(0.25,\, (100 - \text{base}) / 30\big)" />.</li>
                <li><strong>Δv:</strong> subtracts <MathInline tex="25 \times \Delta v\text{ penalty}" /> relative to 384,400 km distance.</li>
                <li><strong>Long stay:</strong> stays over 14 days at non-polar sites subtract <code>2.2 pts/extra day</code> (capped at 28).</li>
              </ul>
              <h3>The 3D globe risk layer</h3>
              <p>
                The colored 3D globe overlay combines normalized slope, Earth visibility, and
                illumination using cubic <MathInline tex="\operatorname{smoothstep}(t) = t^2(3 - 2t)" /> transitions so limb
                terminators fade smoothly:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\text{risk}_{\text{px}} &= \operatorname{clamp}\!\big(0.38\,\text{slope} + 0.32\,(1 - \text{Earth\_vis}) + 0.30\,(1 - \text{illum}),\; 0.05,\; 0.96\big) \\
S &= \operatorname{smoothstep}(\hat{\mathbf{s}} \cdot \hat{\mathbf{u}}_{\text{subsolar}},\; -0.05,\; 0.28) \\
\text{illum} &= \operatorname{clamp}\!\big(S \cdot (1 - 0.18\,\text{slope} - 0.32\,\max(0, \text{dark\_pocket})) + 0.05\,\text{polar\_factor},\; 0.04,\; 0.98\big)
\end{aligned}`} />
              <p>
                When LOLA gradients are absent, slope falls back to a procedural pattern; the globe&apos;s
                &ldquo;elevation&rdquo; color ramp is likewise a synthetic visual composition, whereas
                the dedicated slope texture and site terrains use real LOLA/NAC data.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="horizon-occlusion" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">05</span>
              <span className="learn-topic-label"><strong>Real mountain horizons &amp; grazing light</strong><small>360° terrain raymarching and shadows</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>5. Real mountain horizons and grazing-angle lighting</h2>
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
                a <strong>horizon elevation map</strong> for each site.
              </p>
              <p>
                From each grid cell, rays march outward from 180 m to 18 km across 360° of azimuth
                and record the steepest terrain angle:
              </p>
              <MathBlock tex={String.raw`\text{horizon\_el}(\text{az}) = \max_{d} \left[ \operatorname{atan2}\!\left(h(d, \text{az}) - h_0 - \frac{d^2}{2 R_{\text{moon}}},\; d\right) \right]`} />
              <p>
                Notice the <MathInline tex="-d^2 / (2 R_{\text{moon}})" /> term: lunar curvature lowers distant ridges,
                just like Earth&apos;s curvature hides distant ships. At runtime, the surface shader
                looks up <code>horizon_el</code> at the Sun&apos;s azimuth and compares it to the
                Sun&apos;s elevation (accounting for the solar angular radius):
              </p>
              <MathBlock tex={String.raw`\text{sun\_visible} = \operatorname{smoothstep}\!\big(\text{horizon\_el} - 0.27^\circ,\; \text{horizon\_el} + 0.27^\circ,\; \text{sun\_el}\big)`} />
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
              <span className="learn-topic-number">06</span>
              <span className="learn-topic-label"><strong>Polar stereographic projection</strong><small>Why the Risk Map avoids polar distortion</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>6. Polar stereographic projection in the Risk Map</h2>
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
                communication, slope safety, and velocity cost (<MathInline tex="\Delta v" />). With default weights —30, 25,
                30, and 15— it computes a weighted average:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\text{suitability} &= \frac{\sum_i (\text{score}_i \cdot w_i)}{\sum_i w_i} \\
\text{risk} &= 1 - \frac{\text{suitability}}{100}
\end{aligned}`} />
              <p>
                Totals of 80+ are low risk; 60–79, moderate; below 60, high. Component updates work
                like this:
              </p>
              <ul>
                <li><strong>Sun:</strong> 8 stay samples averaged and blended: <MathInline tex="0.55 \times \text{base} + 0.45 \times \text{Sun}\%" />.</li>
                <li><strong>Earth:</strong> visible-Earth fraction blended 50/50 with base.</li>
                <li><strong>Slope:</strong> adjusted by <MathInline tex="(\text{maxSlope} - 12^\circ) \times 1.5 \times \max\!\big(0.25,\, (100 - \text{base}) / 30\big)" />.</li>
                <li><strong>Δv:</strong> subtracts <MathInline tex="25 \times \Delta v\text{ penalty}" /> relative to 384,400 km distance.</li>
                <li><strong>Long stay:</strong> stays over 14 days at non-polar sites subtract <code>2.2 pts/extra day</code> (capped at 28).</li>
              </ul>
              <h3>The 3D globe risk layer</h3>
              <p>
                The colored 3D globe overlay combines normalized slope, Earth visibility, and
                illumination using cubic <MathInline tex="\operatorname{smoothstep}(t) = t^2(3 - 2t)" /> transitions so limb
                terminators fade smoothly:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\text{risk}_{\text{px}} &= \operatorname{clamp}\!\big(0.38\,\text{slope} + 0.32\,(1 - \text{Earth\_vis}) + 0.30\,(1 - \text{illum}),\; 0.05,\; 0.96\big) \\
S &= \operatorname{smoothstep}(\hat{\mathbf{s}} \cdot \hat{\mathbf{u}}_{\text{subsolar}},\; -0.05,\; 0.28) \\
\text{illum} &= \operatorname{clamp}\!\big(S \cdot (1 - 0.18\,\text{slope} - 0.32\,\max(0, \text{dark\_pocket})) + 0.05\,\text{polar\_factor},\; 0.04,\; 0.98\big)
\end{aligned}`} />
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
              <span className="learn-topic-number">07</span>
              <span className="learn-topic-label"><strong>Propellant, Tsiolkovsky &amp; TWR</strong><small>How much fuel a spacecraft needs for Δv</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>7. Propellant and vehicle capacity</h2>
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
                impulse <MathInline tex="I_{\text{sp}}" /> measures engine efficiency and <MathInline tex="g_0" /> (9.80665 m/s²)
                is standard gravity. Their product is the effective exhaust velocity:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
v_e &= I_{\text{sp}} \cdot g_0 \\
\frac{m_0}{m_f} &= \exp\!\left(\frac{\Delta v}{v_e}\right) \\
m_{\text{prop}} &= m_0 - m_f \\
\Delta v_{\max} &= v_e \ln\!\left(\frac{m_0}{m_{\text{dry}}}\right)
\end{aligned}`} />
              <p>
                <MathInline tex="m_0" /> is initial mass (dry mass + payload + propellant) and <MathInline tex="m_f" /> is
                mass after burn. Because propellant appears inside an exponential, each extra km/s of
                <MathInline tex="\Delta v" /> demands exponentially more fuel. The feasibility check compares required fuel and <MathInline tex="\Delta v" />
                against the selected spacecraft&apos;s limits (omitting reserves and boil-off).
              </p>
              <p>
                In the vehicle selector, liftoff thrust-to-weight ratio is{" "}
                <MathInline tex="\text{TWR} = \frac{F_{\text{thrust}}}{m \cdot g_0}" /> (must exceed 1 to lift off vertically), initial
                net acceleration is <MathInline tex="a = \frac{F_{\text{thrust}}}{m} - g_0" />, and lunar payload margin
                subtracts any added mass above nominal from the reference payload capacity.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="safety-margins" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">08</span>
              <span className="learn-topic-label"><strong>Mission safety margins</strong><small>Comparing worst-case streaks against vehicle limits</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>8. Mission safety margins</h2>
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
              <MathBlock tex={String.raw`\text{margin} = \frac{\text{vehicle limit} - \text{worst measured value}}{\text{vehicle limit}}`} />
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
      {/* ASTRODYNAMICS & 3D ENGINE                                           */}
      {/* =================================================================== */}
      <section className={styles.group} aria-label="Astrodynamics and 3D Engine">
        <div className={styles.groupHeader}>
          <h3 className={styles.groupTitle}>Astrodynamics &amp; 3D Engine</h3>
        </div>

        <div className="learn-topic-grid">
          <details id="launch-windows" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">01</span>
              <span className="learn-topic-label"><strong>Earth launch windows &amp; azimuth</strong><small>Rotating launchpad, orbital plane, and departure timing</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>1. Launch windows from Earth</h2>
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
                launchpad unit vector <MathInline tex="\hat{\mathbf{u}}_{\text{site}}" />, and the Moon&apos;s direction{" "}
                <MathInline tex="\hat{\mathbf{u}}_{\text{moon}}" /> via the cross product:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\mathbf{n} &= \operatorname{normalize}(\hat{\mathbf{u}}_{\text{site}} \times \hat{\mathbf{u}}_{\text{moon}}) \quad (\text{flipped if } n_z < 0\text{ for prograde}) \\
\mathbf{v}_{\text{dir}} &= \mathbf{n} \times \hat{\mathbf{u}}_{\text{site}} \\
\text{launch azimuth} &= \operatorname{atan2}(\mathbf{v}_{\text{dir}} \cdot \hat{\mathbf{E}},\; \mathbf{v}_{\text{dir}} \cdot \hat{\mathbf{N}}) \bmod 360^\circ \\
i &= \arccos(n_z)
\end{aligned}`} />
              <p>
                From the parking orbit altitude <code>h_park</code> and lunar distance, vis-viva gives
                the initial estimate for the translunar injection burn, and the calendar ranks candidate
                departure minutes by plane alignment and Δv cost.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="ephemeris-libration" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">02</span>
              <span className="learn-topic-label"><strong>Orbits, DE440 ephemerides &amp; libration</strong><small>Periodic lunar series vs. JPL numerical ephemeris</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>2. Analytical orbits, DE440 ephemerides, and libration</h2>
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
                ecliptic longitude <MathInline tex="\lambda" />, latitude <MathInline tex="\beta" />, and distance <MathInline tex="r" />:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
L &= 218.3164477^\circ + 13.17639648^\circ\, d \quad (\text{mean longitude}) \\
M &= 134.9633964^\circ + 13.06499295^\circ\, d \quad (\text{lunar mean anomaly}) \\
F &=  93.2720950^\circ + 13.22935024^\circ\, d \quad (\text{argument of latitude}) \\
D &= 297.8501921^\circ + 12.19074912^\circ\, d \quad (\text{mean elongation}) \\[6pt]
\lambda_{\text{Moon}} &= L + 6.289\sin(M) + 1.274\sin(2D - M) + 0.658\sin(2D) \\
                      &\quad + 0.214\sin(2M) - 0.186\sin(M_{\text{Sun}}) - 0.114\sin(2F) \\
\beta_{\text{Moon}}  &= 5.128\sin(F) + 0.281\sin(M + F) + 0.278\sin(M - F) + 0.173\sin(2D - F) \\
r_{\text{Moon}}      &= 385{,}000.56 - 20{,}905.36\cos(M) - 3{,}699.11\cos(2D - M) \\
                      &\quad - 2{,}955.97\cos(2D) - 569.93\cos(2M) \quad [\text{km}]
\end{aligned}`} />
              <p>
                For the Sun, it applies the equation of center:{" "}
                <MathInline tex="\lambda_{\text{Sun}} = 280.459^\circ + 0.98564736^\circ d + 1.915^\circ\sin(g) + 0.02^\circ\sin(2g)" /> and{" "}
                <MathInline tex="r_{\text{Sun}} = \big(1.00014 - 0.01671\cos(g) - 0.00014\cos(2g)\big) \times 149{,}597{,}870.7\text{ km}" />.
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
              <span className="learn-topic-number">03</span>
              <span className="learn-topic-label"><strong>Transit physics: vis-viva to 3-body gravity</strong><small>Why the indirect lunar term appears in Earth-centered ECI</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>3. Transit physics: from vis-viva to 3 bodies</h2>
              <p className="learn-plain">Getting to the Moon is not only about Earth&apos;s gravity: the Moon pulls on the spacecraft too, so a real path is not a simple ellipse. In theory this is solved with three-body physics, though in this app we rely directly on NASA&apos;s data instead of computing the full three-body problem from scratch.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                A first estimate for leaving a circular parking orbit uses the two-body{" "}
                <strong>vis-viva</strong> equation:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
v_{\text{circular}} &= \sqrt{\frac{\mu_E}{r}} \\
v^2 &= \mu_E \left(\frac{2}{r} - \frac{1}{a}\right) \\
\Delta v_{\text{dep}} &\approx v_{\text{transfer}}(\text{perigee}) - v_{\text{circular}}
\end{aligned}`} />
              <p>
                Once a spacecraft approaches the Moon (~66,100 km Hill/SOI region), Earth&apos;s
                two-body ellipse breaks down. In astrodynamics, an Earth-centered trajectory obeys the
                restricted three-body equations of motion:
              </p>
              <MathBlock tex={String.raw`\mathbf{a} = -\mu_E \frac{\mathbf{r}}{\lVert\mathbf{r}\rVert^3} + \mu_L \left( \frac{\mathbf{r}_L - \mathbf{r}}{\lVert\mathbf{r}_L - \mathbf{r}\rVert^3} - \frac{\mathbf{r}_L}{\lVert\mathbf{r}_L\rVert^3} \right)`} />
              <p>
                Here <MathInline tex="\mathbf{r}" /> is the spacecraft&apos;s position and <MathInline tex="\mathbf{r}_L" /> is the
                Moon&apos;s position. The extra <strong>indirect term</strong>{" "}
                <MathInline tex="-\mathbf{r}_L / \lVert\mathbf{r}_L\rVert^3" /> appears because our coordinate origin is attached to Earth,
                and Earth itself is accelerating toward the Moon under lunar gravity — subtracting
                Earth&apos;s acceleration keeps the relative motion physically exact.
              </p>
              <p>
                <strong>How this app does it:</strong> rather than running a full three-body mission
                propagator from scratch, we use <strong>NASA&apos;s data</strong> (JPL DE440 ephemerides
                and Horizons reference data) for the underlying positions and trajectories, and build the
                planning and 3D visualization on top of it.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="numerical-solver" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">04</span>
              <span className="learn-topic-label"><strong>Numerical solver: RK45, Newton &amp; Hermite</strong><small>Adaptive integration, targeting perilune, and powered descent</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>4. How the computer solves the full 5-leg trajectory</h2>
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
                <li><strong>Bisection for Powered Descent Initiation (<code>_find_pdi</code>):</strong> propagates the circular lunar orbit at <MathInline tex="\omega = \sqrt{\mu_L / r^3}" />, samples candidate passes, and refines the exact descent start time via bisection.</li>
                <li><strong>Cubic Hermite descent (<code>polar_path</code>):</strong> connects orbital position/velocity <MathInline tex="(\mathbf{r}_0, \mathbf{v}_0)" /> to landing site position/velocity <MathInline tex="(\mathbf{r}_f, \mathbf{v}_f)" /> with <MathInline tex="C^1" /> continuity; braking <MathInline tex="\Delta v" /> is estimated from its second derivative.</li>
              </ul>
              <p>
                The solver&apos;s reported <MathInline tex="\Delta v" /> sums translunar injection, lunar orbit insertion{" "}
                (<MathInline tex="\sqrt{\mu_L / r}" />), and descent braking; the drawn Earth ascent leg is excluded
                from that orbital <MathInline tex="\Delta v" /> budget.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="optimization" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">05</span>
              <span className="learn-topic-label"><strong>Fast approximations &amp; optimization</strong><small>Short-horizon celestial motion with smooth cubics</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>5. Fast approximations and optimization</h2>
              <p className="learn-plain">Computing the exact positions of the Moon, Sun, and Earth at every instant would slow the browser down. Instead, over short spans of time, the app connects a few exact points with smooth curves so moving through time feels fluid.</p>
              <details className="learn-more">
                <summary className="learn-more-summary">
                  <span className="learn-more-closed">Read more</span>
                  <span className="learn-more-open">Show less</span>
                  <span className="learn-more-chevron" aria-hidden="true"></span>
                </summary>
                <div className="learn-more-body">
              <p>
                Over a short horizon (a few hours or days), the Moon, Earth, and Sun follow smooth,
                gently curved paths. Rather than recomputing heavy orbital math for every intermediate
                instant, the app evaluates exact anchor states <MathInline tex="(\mathbf{p}_0, \mathbf{v}_0)" /> and{" "}
                <MathInline tex="(\mathbf{p}_1, \mathbf{v}_1)" /> separated by <MathInline tex="\Delta T" /> and
                interpolates between them with a <strong>smooth cubic Hermite polynomial</strong> for{" "}
                <MathInline tex="t \in [0, 1]" />:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\mathbf{p}(t) &= h_{00}(t)\,\mathbf{p}_0 + h_{10}(t)\,\Delta T\,\mathbf{v}_0 + h_{01}(t)\,\mathbf{p}_1 + h_{11}(t)\,\Delta T\,\mathbf{v}_1 \\
h_{00}(t) &= 2t^3 - 3t^2 + 1, \qquad h_{10}(t) = t^3 - 2t^2 + t \\
h_{01}(t) &= -2t^3 + 3t^2, \qquad\; h_{11}(t) = t^3 - t^2
\end{aligned}`} />
              <p>
                Because the cubic matches both position and velocity at each endpoint, the motion keeps{" "}
                <MathInline tex="C^1" /> continuity — no sudden kinks in direction or speed — while reducing
                every frame&apos;s update to a handful of multiplications.
              </p>
              <p>
                Combined with precomputed horizon maps, packed slope
                textures, and adaptive solver steps, this keeps interactive exploration fluid without
                sacrificing physical realism on the scales that matter.
              </p>
                </div>
              </details>
            </div>
          </details>

          <details id="rendering" className="learn-topic">
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">06</span>
              <span className="learn-topic-label"><strong>3D rendering, quaternions &amp; Gaia stars</strong><small>Slerp, Pogson magnitude law, and linear color space</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>6. How the 3D scene is rendered</h2>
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
              <MathBlock tex={String.raw`\text{relative brightness} \propto 10^{-0.4\,(m - 1)}`} />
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
              <span className="learn-topic-number">07</span>
              <span className="learn-topic-label"><strong>Phone gyroscope, touch &amp; gimbal lock</strong><small>Quaternion orientation fusion and pitch clamping</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>7. Gyroscope, touch controls, and gimbal lock</h2>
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
                To avoid gimbal lock, the surface viewer converts device angles into a unit quaternion{" "}
                <MathInline tex="q" />, corrects for screen orientation and back-facing camera alignment, and
                measures rotation relative to the starting pose:
              </p>
              <MathBlock tex={String.raw`q_{\text{rel}} = q_{\text{ref}}^{-1} \cdot q_{\text{current}}`} />
              <p>
                This places the initial framing straight ahead at an eye height of 1.7 m. Sensor access
                requires HTTPS and explicit permission on iOS. Without a gyroscope, pointer or touch
                drag updates yaw and pitch directly, clamping pitch to <MathInline tex="\pm 1.5\text{ rad}" /> (~±86°) so
                the camera never flips upside down:
              </p>
              <MathBlock tex={String.raw`\begin{aligned}
\text{yaw}_{\text{new}}   &= \text{yaw}_{\text{prev}} - 0.004\,\Delta x_{\text{px}} \\
\text{pitch}_{\text{new}} &= \operatorname{clamp}\!\big(\text{pitch}_{\text{prev}} - 0.004\,\Delta y_{\text{px}},\; -1.5,\; +1.5\big)\text{ rad}
\end{aligned}`} />
                </div>
              </details>
            </div>
          </details>

          <details id="limits" className={`learn-topic ${styles.topicFull}`}>
            <summary className="learn-topic-summary">
              <span className="learn-topic-number">08</span>
              <span className="learn-topic-label"><strong>Measured data vs. approximations</strong><small>What comes from NASA/ESA data and what is modeled</small></span>
              <span className="learn-topic-toggle" aria-hidden="true"></span>
            </summary>
            <div className="learn-topic-content">
              <h2>8. Measured data vs. approximation</h2>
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
                    <tr><td>14 site terrains</td><td>5 m/px LROC NAC / LOLA DEMs, spherical drop, and precomputed horizon maps.</td><td>Curvature uses a local parabolic drop; horizons precomputed over 180 m–18 km.</td></tr>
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
    </>
  );
}

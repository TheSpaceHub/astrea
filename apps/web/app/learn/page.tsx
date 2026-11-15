/** Interactive guide to the calculations behind Lunar Planner. */
import styles from "./learn.module.css";

export default function LearnPage() {
  return (
    <div className={styles.page} lang="en">
      <header className="learn-header">
        <p className="learn-eyebrow"><span aria-hidden="true" /> BEHIND THE SCENES · INTERACTIVE GUIDE</p>
        <h1>A guided tour through lunar science</h1>
        <p className="learn-lead">
          Pick a date and a place; the app computes where the Sun, Earth, and Moon are, what the terrain looks like, and what trajectory could take you there.
        </p>
        <aside className="learn-note">
          <span className="learn-note-icon" aria-hidden="true">✦</span>
          <span><strong>No math background needed to start.</strong> Open any topic you are curious about: first comes the intuition, and inside you will find the equations and their limits.</span>
        </aside>
      </header>

      <div className="learn-overview" aria-label="Overall calculation flow">
        <div className="learn-overview-heading">
          <p className="learn-overview-title">FROM YOUR QUESTION TO THE SCENE</p>
          <span>One step at a time</span>
        </div>
        <ol className="learn-flow">
          <li><span className="learn-flow-icon">01</span><span><strong>Choose</strong><small>A time and a place</small></span></li>
          <li><span className="learn-flow-icon">02</span><span><strong>Locate</strong><small>Sun, Moon, and Earth</small></span></li>
          <li><span className="learn-flow-icon">03</span><span><strong>Build</strong><small>Terrain and motion</small></span></li>
          <li><span className="learn-flow-icon">04</span><span><strong>Explore</strong><small>Routes, light, and landscape</small></span></li>
        </ol>
      </div>

      <div className="learn-topics-heading">
        <div><p className="learn-eyebrow">YOU SET THE PACE</p><h2>Where would you like to start?</h2></div>
        <span>10 topics · optional formulas</span>
      </div>
      <div className="learn-topic-grid">
      <details id="coordinates" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">01</span>
    <span className="learn-topic-label"><strong>Where is everything?</strong><small>From a point on the map to a 3D position</small></span>
    <span className="learn-topic-equation">3D position</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>1. Coordinates and units: where everything is</h2>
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

      <details id="sky" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">02</span>
    <span className="learn-topic-label"><strong>What are the celestial bodies doing?</strong><small>Orbits, phases, and eclipses</small></span>
    <span className="learn-topic-equation">orbits · light</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>2. Moon, Sun, phases, and eclipses</h2>
        <h3>Time is measured from a reference epoch</h3>
        <p>
          For the astronomical model in the lunar view, the app first computes the number of days
          since J2000: January 1, 2000 at 12:00 UTC. That value lets it evaluate approximate
          positions of the Sun and Moon for any chosen date.
        </p>
        <h3>An orbit is a position that changes over time</h3>
        <p>
          The educational Moon model starts from mean orbital elements and adds the main periodic
          terms. For example, its ecliptic longitude is approximated with a sum of waves:
        </p>
        <pre className="learn-formula"><code>λ Moon = L + 6.289 sin(M) + 1.274 sin(2D − M)
          + 0.658 sin(2D) + 0.214 sin(2M) − 0.186 sin(M Sun) − 0.114 sin(2F)</code></pre>
        <pre className="learn-formula"><code>L = 218.3164477° + 13.17639648° × days J2000
M = 134.9633964° + 13.06499295° × days J2000
F = 93.272095° + 13.22935024° × days J2000
D = 297.8501921° + 12.19074912° × days J2000</code></pre>
        <p>
          <code>L</code> is the mean longitude; <code>M</code>, the Moon&apos;s mean anomaly;
          <code>D</code>, the mean elongation between Sun and Moon; and <code>F</code>, the
          argument of latitude relative to the orbital plane. Lunar latitude and distance are also
          computed with periodic sums. For the Sun, longitude is approximated from its mean motion
          and the equation of center, which corrects for the elliptical orbit.
        </p>
        <pre className="learn-formula"><code>β Moon = 5.128 sin(F) + 0.281 sin(M + F) + 0.278 sin(M − F) + 0.173 sin(2D − F)
r Moon = 385,000.56 − 20,905.36 cos(M) − 3,699.11 cos(2D − M)
         − 2,955.97 cos(2D) − 569.93 cos(2M)   [km]
g Sun = 357.529° + 0.98560028° × days J2000
λ Sun = 280.459° + 0.98564736° × days J2000 + 1.915° sin(g) + 0.02° sin(2g)</code></pre>
        <pre className="learn-formula"><code>Sun distance = (1.00014 − 0.01671 cos(g) − 0.00014 cos(2g)) × 149,597,870.7 km</code></pre>
        <p>
          Sine and cosine arguments are converted to radians. The Moon&apos;s mean orientation is
          built by applying rotations around axes; for Earth, the model computes Greenwich Mean
          Sidereal Time with
          <code>GMST = 280.46061837° + 360.98564736629° × days J2000</code> and adds Earth&apos;s
          obliquity. These formulas are a fast approximation, not mission-grade navigation ephemerides.
        </p>
        <p>
          Next, a 3D rotation orients the Moon&apos;s axes (including its 1.543° axial tilt) and
          computes which lunar coordinate has the Sun or Earth directly overhead. That point is
          called the <em>subsolar</em> or <em>sub-Earth</em> point. The apparent shift of Earth&apos;s
          direction caused by the elliptical orbit and lunar tilt produces the optical libration
          visible on the globe.
        </p>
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
        <h3>Eclipses: two overlapping disks</h3>
        <p>
          The app computes directions to the Sun and to the occulting body. The apparent angular
          radius of a body of radius <code>R</code> at distance <code>d</code> is
          <code>α = asin(R / d)</code>. The angular separation between centers comes from the
          angle between their unit vectors. Using those two apparent radii and that separation,
          the app computes the intersection area of two circles and divides it by the area of the
          solar disk. The result ranges from 0 (no eclipse) to 1 (Sun completely covered).
        </p>
        <p>When the disks partially overlap, the shared area uses the geometric two-circle intersection formula:</p>
        <pre className="learn-formula"><code>A = r₁² acos((d² + r₁² − r₂²)/(2dr₁))
  + r₂² acos((d² + r₂² − r₁²)/(2dr₂))
  − ½ √((-d+r₁+r₂)(d+r₁−r₂)(d−r₁+r₂)(d+r₁+r₂))</code></pre>
        <p>In this formula, <code>r₁</code> and <code>r₂</code> are angular radii and <code>d</code> is the angular separation between centers.</p>

  </div>
</details>

      <details id="local-sky" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">03</span>
    <span className="learn-topic-label"><strong>What would you see from there?</strong><small>Direction to the Sun and Earth from the ground</small></span>
    <span className="learn-topic-equation">local sky</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>3. What is visible from the lunar surface</h2>
        <p>
          To answer &ldquo;which way is the Sun?&rdquo;, the observer&apos;s position is subtracted
          from the body&apos;s position. The result is projected onto three perpendicular directions:
          East, North, and Up. In the code those projections are called <code>E</code>, <code>N</code>,
          and <code>U</code>.
        </p>
        <pre className="learn-formula"><code>distance ρ = √(E² + N² + U²)
elevation = asin(U / ρ)
azimuth = atan2(E, N), normalized to 0°…360°
East = 90° · South = 180° · West = 270°</code></pre>
        <p>
          Elevation tells how many degrees the object is above the horizon. Azimuth gives the
          horizontal compass direction, starting at north and increasing toward east.
          <code>atan2</code> is used because it resolves all four quadrants unambiguously.
        </p>
        <p>
          The Sun and Earth have apparent angular size, not zero-width points. Their angular
          semidiameter is computed with <code>α = asin(R / ρ)</code>. The lower limb is
          approximated as <code>elevation − α</code>; the disk starts rising when the center&apos;s
          elevation exceeds <code>−α</code>. In the profile lighting calculation, the fraction
          above the horizon is linearly approximated as:
        </p>
        <pre className="learn-formula"><code>fraction above horizon = clamp((elevation + α) / (2α), 0, 1)
local light = fraction above horizon × (1 − eclipsed solar fraction)</code></pre>
        <p>
          This is a disk-height approximation rather than the exact circular-segment area. The
          ephemeris visibility check is boolean: it marks the body visible when its upper limb
          clears the ideal horizon.
        </p>
        <p>
          Over a range of dates, the calculation is repeated at steps separated by the chosen
          interval. Lit-time fraction is estimated by counting or averaging those samples. More
          samples capture fast transitions better; a coarse series can miss brief sunrises,
          sunsets, or eclipses.
        </p>
        <p>
          In stay planning, days are counted inclusively between the start and end dates. The app
          takes between 2 and 12 samples across the stay, averages lunar illumination, and derives
          a small indicator <code>round((mean illumination − 0.5) × 12)</code>. That is a phase
          indicator for the UI, not electrical power available from solar panels.
        </p>

  </div>
</details>

      <details id="terrain" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">04</span>
    <span className="learn-topic-label"><strong>How does a map become a landscape?</strong><small>Elevations, craters, and slopes</small></span>
    <span className="learn-topic-equation">relief · slope</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>4. Terrain, slopes, and maps</h2>
        <p>
          A DEM (Digital Elevation Model) is a grid where each pixel stores a height. For the
          surface scenes, each mesh vertex height is the DEM elevation minus the center
          elevation of the patch, so the landing point sits near height zero.
        </p>
        <p>
          The lunar surface curves. Over a small patch, the flat-plane approximation is corrected
          by the drop of a sphere below its tangent plane:
        </p>
        <pre className="learn-formula"><code>drop ≈ − (East² + North²) / (2 × lunar radius)
vertex height = relative DEM height + drop</code></pre>
        <p>
          This is a local spherical curvature approximation suitable for building nearby ground; it
          does not replace a full geodetic model. Textures are mapped with UV coordinates. On an
          equirectangular map, longitude maps to horizontal position and latitude maps to vertical
          position.
        </p>
        <pre className="learn-formula"><code>latitude° ≈ site latitude° + (North / lunar radius in m) × 180/π
longitude° ≈ site longitude° + (East / (lunar radius in m × cos(site latitude))) × 180/π</code></pre>
        <h3>How slope is computed</h3>
        <p>
          Slope compares how fast height changes with distance toward east and toward north. If
          those partial derivatives are <code>∂h/∂E</code> and <code>∂h/∂N</code>, then:
        </p>
        <pre className="learn-formula"><code>slope = atan(√((∂h/∂E)² + (∂h/∂N)²))
slope in degrees = slope in radians × 180 / π</code></pre>
        <p>
          The data pipeline computes those differences from the LOLA DEM. The global lunar relief
          map also stores both gradient components in its red and green channels; the shader
          decodes them and perturbs the lighting normal. That simulates crisp crater shadows
          without turning every map pixel into geometry.
        </p>
        <p>
          A color texture describes appearance; a DEM describes height; a gradient map describes
          local tilt. They are distinct products. Deciding whether the Sun is blocked by a ridge
          also requires marching along the terrain profile from the observer and comparing terrain
          elevation angles against solar elevation at each azimuth. The current scoring sky model
          still uses an ideal horizon, whereas the 3D surface scene uses precomputed site horizon
          maps.
        </p>
        <p>
          In the surface scene, the Sun and Earth are placed at a fixed visual distance of 5 km
          along their computed azimuth and elevation. That distance is a rendering scale, not the
          physical distance. Apparent angular size is approximately preserved so both disks appear
          at a realistic angular scale.
        </p>

  </div>
</details>

      <details id="scores" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">05</span>
    <span className="learn-topic-label"><strong>Which site is best?</strong><small>Sunlight, communications, slope, and cost</small></span>
    <span className="learn-topic-equation">compare sites</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>5. Site scoring and map overlays</h2>
        <p>
          The suitability card combines four 0–100 scores: illumination, direct Earth
          communication, slope safety, and velocity cost (Δv). With the default UI weights —30, 25,
          30, and 15— a weighted average is computed:
        </p>
        <pre className="learn-formula"><code>suitability = Σ(scoreᵢ × weightᵢ) / Σ(weights)
risk = 1 − suitability / 100</code></pre>
        <p>
          A total of 80 or above is labeled low risk; 60 to 79, moderate; below 60, high. Changing
          the weights changes how much each criterion matters, without altering the orbit or the
          terrain.
        </p>
        <p>The components are updated as follows:</p>
        <ul>
          <li><strong>Sun:</strong> eight samples are taken across the stay or window, illuminated fractions are averaged, and blended with the base score: <code>0.55 × base + 0.45 × Sun percentage</code>.</li>
          <li><strong>Earth:</strong> samples with Earth visible are averaged and blended 50/50 with the base score.</li>
          <li><strong>Slope:</strong> if the vehicle&apos;s maximum slope tolerance is provided, the adjustment is <code>(max slope − 12°) × 1.5 × max(0.25, (100 − base) / 30)</code>.</li>
          <li><strong>Δv:</strong> <code>25 × Δv penalty</code> is subtracted from the base. The lunar-distance penalty compares the computed distance against 384,400 km.</li>
          <li><strong>Long stay:</strong> staying more than 14 days at a non-polar site subtracts <code>2.2 points per extra day</code>, capped at 28.</li>
        </ul>
        <p>
          Finally, each component is clamped to the 10–99 range. Base scores per site are marked in
          the code as provisional profiles. Therefore, the output is a useful index for comparing
          scenarios in this demo, not a landing safety certification.
        </p>
        <h3>The risk layer drawn on the globe</h3>
        <p>
          The 3D colored overlay uses its own recipe, independent from the card. It normalizes
          slope, approximate Earth visibility, and approximate illumination, then combines:
        </p>
        <pre className="learn-formula"><code>pixel risk = clamp(0.38 × slope
                  + 0.32 × (1 − Earth visibility)
                  + 0.30 × (1 − illumination), 0.05, 0.96)</code></pre>
        <p>
          Per-pixel illumination starts from the dot product between the site normal and the
          subsolar direction —equivalent to the cosine of the central angle—. Earth visibility is
          also approximated by smoothing the dot product between local direction and sub-Earth
          direction. Both use the cubic curve <code>t² × (3 − 2t)</code>, where
          <code>t = clamp((x − start) / (end − start), 0, 1)</code>, avoiding a harsh edge. For the
          Sun, <code>x</code> is smoothed between −0.05 and 0.28; for Earth, between −0.14 and 0.14.
        </p>
        <pre className="learn-formula"><code>S = smoothstep(site·subsolar dot, −0.05, 0.28)
illumination = clamp(S × (1 − 0.18 slope − 0.32 max(0, dark pocket))
                    + 0.05 × polar factor, 0.04, 0.98)
normalized slope = clamp(slope in degrees / 12, 0.04, 0.98)</code></pre>
        <p>
          Final risk is clamped to <code>0.05…0.96</code> to color the map. When LOLA gradients are
          absent, slope falls back to a synthetic formula of regions, ridges, and noise.
        </p>
        <p>
          Synthetic elevation color uses the expression
          <code>clamp(0.54 − 0.28·maria − 0.36·SPA + 0.18·(1 − Earth visibility) + 0.16·(noise − 0.5), 0.02, 0.98)</code>.
          &ldquo;Maria&rdquo;, &ldquo;SPA&rdquo; (South Pole–Aitken basin), and &ldquo;noise&rdquo;
          are procedural visualization patterns; that expression does not read LOLA heights.
        </p>
        <p>
          In that overlay, &ldquo;Earth visibility&rdquo; is smoothed around the lunar limb;
          &ldquo;illumination&rdquo; uses the subsolar position, an approximate slope penalty, and a
          polar shadow pattern. When no LOLA gradient is loaded, slope uses a synthetic pattern.
          The layer labeled &ldquo;elevation&rdquo; on that globe overlay is also a synthetic visual
          composition and should not be read as raw DEM heights. The lunar slope map and site
          terrains do use the loaded LOLA/NAC data.
        </p>

  </div>
</details>

      <details id="trajectory" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">06</span>
    <span className="learn-topic-label"><strong>What would the trip look like?</strong><small>From liftoff to lunar descent</small></span>
    <span className="learn-topic-equation">staged flight</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>6. Launch and transit to the Moon</h2>
        <h3>Orbital speed and departure burn</h3>
        <p>
          For a circular orbit around a body with gravitational parameter
          <code>μ = G × mass</code>, the orbital speed is:
        </p>
        <pre className="learn-formula"><code>v circular = √(μ / r)</code></pre>
        <p>
          To estimate leaving Earth orbit toward lunar distance, the app also uses the vis-viva
          equation, relating speed to focal distance <code>r</code> and semi-major axis
          <code>a</code>:
        </p>
        <pre className="learn-formula"><code>v² = μ × (2/r − 1/a)
departure Δv ≈ transfer speed at perigee − v circular</code></pre>
        <p>
          <code>Δv</code> (delta-v) is the velocity change the engine must provide. It is not the
          spacecraft&apos;s final speed: it measures the total propulsive effort required.
        </p>
        <h3>The full trajectory</h3>
        <p>
          The planner builds five legs: ascent to parking orbit, parking-orbit coast, Earth–Moon
          transfer, insertion into a ~100 km circular lunar orbit, and powered descent to the chosen
          site. During the transfer, motion is integrated in an inertial frame. Acceleration
          includes Earth and lunar gravity, plus the indirect term that appears because the origin
          is Earth-centered:
        </p>
        <pre className="learn-formula"><code>a = −μE r / |r|³
    + μL [(rL − r) / |rL − r|³ − rL / |rL|³]</code></pre>
        <p>
          <code>r</code> is the spacecraft position and <code>rL</code> is the Moon&apos;s position.
          The differential equation is integrated with Dormand–Prince 4/5: a numerical method that
          compares two approximations at each step and shrinks or grows the step size to control
          error.
        </p>
        <p>
          A Newton solver then adjusts three unknowns —departure impulse, orbital plane rotation,
          and burn timing— so the spacecraft reaches lunar closest approach at the target altitude.
          In plain words: it tries a trajectory, measures the miss distance, and corrects the
          parameters using how the error responds to each tweak.
        </p>
        <p>
          Lunar orbit insertion uses the circular speed <code>√(μL/r)</code>. The descent curve
          drawn on screen is a cubic Hermite interpolation matching start and end positions and
          velocities; braking Δv is estimated from its acceleration. It is a planning trajectory,
          not a full engine, guidance, atmosphere, or flight-control simulation.
        </p>
        <p>
          The circular lunar orbit is traversed at angular rate <code>ω = √(μL/r³)</code>. The
          descent start time is found by sampling candidate passes and refining the crossing with
          bisection. The Δv reported by the solver sums translunar injection, lunar orbit
          insertion, and descent braking; the drawn Earth ascent leg is not added to that figure.
        </p>

  </div>
</details>

      <details id="vehicle" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">07</span>
    <span className="learn-topic-label"><strong>What can the spacecraft carry?</strong><small>Thrust, propellant, and payload</small></span>
    <span className="learn-topic-equation">mass · thrust</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>7. Propellant and vehicle capacity</h2>
        <p>
          Required propellant is estimated with the ideal Tsiolkovsky rocket equation. Specific
          impulse <code>Isp</code> measures engine efficiency and <code>g₀</code> is standard
          gravity. Their product is the effective exhaust velocity:
        </p>
        <pre className="learn-formula"><code>ve = Isp × g₀
m₀ / mf = exp(Δv / ve)
propellant used = m₀ − mf
max Δv = ve × ln(m₀ / dry mass)</code></pre>
        <p>
          <code>m₀</code> is the initial mass (dry mass plus propellant) and <code>mf</code> is the
          ideal mass after burn. In the calculation, dry mass includes added payload. The
          feasibility check compares computed propellant and required Δv against the selected
          vehicle&apos;s limits. It omits reserves, detailed engine losses, and all consumables of a
          real mission.
        </p>
        <p>
          In the vehicle selector, liftoff thrust-to-weight ratio is
          <code>TWR = thrust / (mass × g₀)</code>. If TWR equals 1, thrust balances weight; to
          lift off vertically it must exceed 1. Initial net acceleration is estimated as
          <code>a = thrust / mass − g₀</code>.
        </p>
        <p>
          Lunar payload margin is a simple estimate: any mass added above the nominal mass is
          subtracted from the reference payload capacity. A lower mass does not automatically
          increase the estimated capacity.
        </p>

  </div>
</details>

      <details id="rendering" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">08</span>
    <span className="learn-topic-label"><strong>How does the scene come alive?</strong><small>Stars, scales, and animation</small></span>
    <span className="learn-topic-equation">data → image</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>8. How the 3D scene is rendered</h2>
        <p>
          The scene turns astronomical positions into camera and mesh transforms using axis swaps,
          scaling, and quaternions. A quaternion represents a 3D orientation without Euler-angle
          gimbal lock. Between two orbital samples, the view can interpolate direction with
          <em>slerp</em> (spherical linear interpolation) and orientation with quaternion
          interpolation. That makes animation smooth; it does not add precision to the source data.
        </p>
        <p>
          The Gaia star catalog is drawn as directions on a celestial sphere. Each star&apos;s
          Cartesian coordinates are normalized to unit length and multiplied by the visual dome
          radius. Apparent magnitude <code>m</code> modulates brightness with a law proportional to
          <code>10^(−0.4 × (m − 1))</code>; cataloged color is converted from sRGB to linear light
          before rendering.
        </p>
        <p>
          The diffuse Milky Way band is generated procedurally from noise and a galactic plane
          normal; sprite galaxies sit at predefined directions. These are artistic assets to
          complete the sky, not a photometric reconstruction of the sky from the Moon. Earth&apos;s
          colors, clouds, solar halo, rocks, and dust particles also rely on textures, materials,
          and lights in addition to computed positions.
        </p>
        <p>
          The star dome is drawn at a finite visual radius, so real stellar distances are not to
          scale. Its job is to keep celestial directions stable around the camera as you look
          around.
        </p>
        <p>
          The flight-plan playback advances along the trajectory&apos;s progress parameter; the play
          button steps that progress at a fixed visual rate. It is designed to inspect the trip on
          screen rather than act as a real-time mission clock.
        </p>

  </div>
</details>

      <details id="gyro" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">09</span>
    <span className="learn-topic-label"><strong>Look around with your phone</strong><small>Gyroscope or touch drag</small></span>
    <span className="learn-topic-equation">phone → look</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>9. Gyroscope and touch controls</h2>
        <p>
          The browser provides orientation angles <code>alpha</code>, <code>beta</code>, and
          <code>gamma</code> fused from the phone&apos;s sensors; it is not a raw single-gyro
          reading. The app converts them from degrees to radians, composes rotations in the proper
          axis order, aligns the back of the device with the camera, and compensates for screen
          rotation. The result becomes a unit quaternion <code>q</code>. The initial orientation is
          saved as a reference:
        </p>
        <pre className="learn-formula"><code>relative rotation = inverse(q reference) × q current</code></pre>
        <p>
          That makes the initial framing the &ldquo;center&rdquo; of the view; moving the phone
          then rotates the camera without translating the observer. The camera stands at an eye
          height of 1.7 m. Sensor access requires a secure context (typically HTTPS) and, on iOS,
          explicit permission requested after tapping a button.
        </p>
        <p>
          Without a gyroscope, pointer or touch drag changes azimuth and elevation: dragging
          horizontally pans left-right and dragging vertically pitches up-down. Pitch is clamped to
          roughly ±86° so the camera never flips upside down. Neither control moves the observer&apos;s
          location; walking requires separate movement controls.
        </p>
        <pre className="learn-formula"><code>new yaw = previous yaw − 0.004 × horizontal drag in pixels
new pitch = clamp(previous pitch − 0.004 × vertical drag, −1.5, +1.5) rad</code></pre>

  </div>
</details>

      <details id="limits" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">10</span>
    <span className="learn-topic-label"><strong>What is measured data vs. an approximation?</strong><small>Measured, computed, and visual</small></span>
    <span className="learn-topic-equation">sources · limits</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>10. Data vs. approximation</h2>
        <div className="learn-table-wrap">
          <table className="learn-table">
            <thead><tr><th>Part</th><th>What it computes or uses</th><th>Limit worth knowing</th></tr></thead>
            <tbody>
              <tr><td>Lunar globe</td><td>Color mosaic and LOLA gradient map loaded by the pipeline.</td><td>The gradient map shades relief visually; it is not a per-pixel high-res DEM mesh.</td></tr>
              <tr><td>Site terrain</td><td>Vertices from local LOLA/NAC elevations; orthoimage or shaded relief for color.</td><td>Local curvature is approximated with a spherical drop formula.</td></tr>
              <tr><td>Phases, sky, and profiles</td><td>Low-precision analytical model with mean elements and periodic terms.</td><td>Designed as an approximate model; scoring sky checks use an ideal horizon.</td></tr>
              <tr><td>Trajectory</td><td>Interpolated DE440 ephemeris inside file coverage; analytical model outside it.</td><td>Ascent and descent include Hermite legs; not a full mission simulation.</td></tr>
              <tr><td>Site scores</td><td>Sky samples, base profiles, editable weights, and heuristic adjustments.</td><td>Base profiles are provisional; the score is not a landing safety certification.</td></tr>
              <tr><td>Deep sky</td><td>Gaia star directions, magnitudes, and colors; sprite galaxies and procedural Milky Way.</td><td>Nebulosity and distant galaxies are artistic enhancements for the visual experience.</td></tr>
            </tbody>
          </table>
        </div>
        <p className="learn-closing">
          The practical rule of thumb is to separate <strong>position</strong> (where an object is),
          <strong> geometry</strong> (its angles or relief), <strong>index</strong> (how options
          are compared), and <strong>rendering</strong> (how it is painted on screen). That way
          you can enjoy a cinematic scene without mistaking a visual effect for a lunar measurement.
        </p>

  </div>
</details>
      </div>
    </div>
  );
}

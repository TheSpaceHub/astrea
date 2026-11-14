/** Guía didáctica de los cálculos que aparecen en Lunar Planner. */
import styles from "./learn.module.css";

export default function LearnPage() {
  return (
    <div className={styles.page} lang="es">
      <header className="learn-header">
        <p className="learn-eyebrow"><span aria-hidden="true" /> DETRÁS DE LA ESCENA · GUÍA INTERACTIVA</p>
        <h1>Una visita guiada por la ciencia lunar</h1>
        <p className="learn-lead">
          Elige una fecha y un lugar; la web calcula dónde están los astros, cómo es el terreno y qué ruta podría llevarte hasta allí.
        </p>
        <aside className="learn-note">
          <span className="learn-note-icon" aria-hidden="true">✦</span>
          <span><strong>No hace falta saber matemáticas para empezar.</strong> Abre el tema que te dé curiosidad: primero va la idea, y dentro encontrarás las cuentas y sus límites.</span>
        </aside>
      </header>

      <div className="learn-overview" aria-label="Flujo general de cálculos">
        <div className="learn-overview-heading">
          <p className="learn-overview-title">DE TU PREGUNTA A LA ESCENA</p>
          <span>Un paso cada vez</span>
        </div>
        <ol className="learn-flow">
          <li><span className="learn-flow-icon">01</span><span><strong>Elegimos</strong><small>Un momento y un lugar</small></span></li>
          <li><span className="learn-flow-icon">02</span><span><strong>Situamos</strong><small>Sol, Luna y Tierra</small></span></li>
          <li><span className="learn-flow-icon">03</span><span><strong>Construimos</strong><small>Relieve y movimiento</small></span></li>
          <li><span className="learn-flow-icon">04</span><span><strong>Lo exploramos</strong><small>Rutas, luz y paisaje</small></span></li>
        </ol>
      </div>

      <div className="learn-topics-heading">
        <div><p className="learn-eyebrow">TÚ MARCAS EL RITMO</p><h2>¿Por dónde quieres empezar?</h2></div>
        <span>10 temas · fórmulas opcionales</span>
      </div>
      <div className="learn-topic-grid">
      <details id="coordinates" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">01</span>
    <span className="learn-topic-label"><strong>¿Dónde está cada cosa?</strong><small>Del punto en el mapa a una posición 3D</small></span>
    <span className="learn-topic-equation">posición en 3D</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>1. Coordenadas y unidades: dónde está cada cosa</h2>
        <p>
          Una posición en el espacio se representa como un vector de tres números:
          <code>(x, y, z)</code>. El vector apunta desde el origen hasta el objeto. Su longitud
          es la distancia: <code>|r| = √(x² + y² + z²)</code>. Para sumar desplazamientos,
          restar posiciones o girar objetos, la web usa operaciones con vectores.
        </p>
        <p>La aplicación cambia de sistema de coordenadas según la tarea:</p>
        <ul>
          <li><strong>ECI J2000:</strong> un marco centrado en la Tierra y orientado respecto a estrellas lejanas; las posiciones orbitales se expresan en kilómetros y las velocidades en km/s.</li>
          <li><strong>Fijo a la Luna:</strong> latitud y longitud selenográficas; la longitud positiva va hacia el este y el radio de referencia lunar es 1&nbsp;737,4 km.</li>
          <li><strong>ENU local:</strong> Este, Norte y Arriba, centrado en el lugar de observación. Así se describen el horizonte y la dirección del Sol o la Tierra.</li>
          <li><strong>Escena 3D:</strong> en la vista orbital, una unidad representa 1&nbsp;000 km; en la vista de superficie, una unidad representa un metro.</li>
        </ul>
        <p>Para convertir latitud <code>φ</code>, longitud este <code>λ</code> y altura <code>h</code> en un punto cartesiano lunar:</p>
        <pre className="learn-formula"><code>r = 1 737,4 km + h / 1 000   (h se da en metros)
x = r cos(φ) cos(λ)
y = r cos(φ) sin(λ)
z = r sin(φ)</code></pre>
        <p>
          Los ángulos de entrada se dan en grados, pero las funciones seno y coseno trabajan en
          radianes. Por eso primero se hace <code>radianes = grados × π / 180</code>. Al dibujar
          el punto en la superficie local, la web lo expresa como Este-Norte-Arriba y después
          cambia los ejes para que “arriba” coincida con el eje vertical de Three.js.
        </p>
        <p>Las tres direcciones locales perpendiculares se forman a partir de esa latitud y longitud:</p>
        <pre className="learn-formula"><code>Arriba  = (cosφ cosλ,  cosφ sinλ, sinφ)
Este    = (−sinλ,       cosλ,      0)
Norte   = (−sinφ cosλ, −sinφ sinλ, cosφ)</code></pre>

  </div>
</details>

      <details id="sky" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">02</span>
    <span className="learn-topic-label"><strong>¿Qué están haciendo los astros?</strong><small>Órbitas, fases y eclipses</small></span>
    <span className="learn-topic-equation">órbitas · luz</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>2. Luna, Sol, fases y eclipses</h2>
        <h3>El tiempo se mide desde una fecha de referencia</h3>
        <p>
          Para el modelo astronómico de la vista lunar, primero se calcula el número de días desde
          J2000: el 1 de enero de 2000 a las 12:00 UTC. Ese número permite evaluar las posiciones
          aproximadas del Sol y la Luna para una fecha elegida.
        </p>
        <h3>Una órbita es una posición que cambia con el tiempo</h3>
        <p>
          El modelo didáctico de la Luna parte de elementos orbitales medios y añade los términos
          periódicos principales. Por ejemplo, su longitud eclíptica se aproxima con una suma de
          ondas:
        </p>
        <pre className="learn-formula"><code>λ Luna = L + 6,289 sin(M) + 1,274 sin(2D − M)
          + 0,658 sin(2D) + 0,214 sin(2M) − 0,186 sin(M Sol) − 0,114 sin(2F)</code></pre>
        <pre className="learn-formula"><code>L = 218,3164477° + 13,17639648° × días J2000
M = 134,9633964° + 13,06499295° × días J2000
F = 93,272095° + 13,22935024° × días J2000
D = 297,8501921° + 12,19074912° × días J2000</code></pre>
        <p>
          <code>L</code> es la longitud media; <code>M</code>, la anomalía media lunar;
          <code>D</code>, la elongación media entre Sol y Luna; y <code>F</code>, la posición
          respecto al plano orbital. La latitud y la distancia lunar se calculan también con
          sumas periódicas. Para el Sol se aproxima la longitud a partir de su movimiento medio
          y de la ecuación del centro, que corrige la órbita elíptica.
        </p>
        <pre className="learn-formula"><code>β Luna = 5,128 sin(F) + 0,281 sin(M + F) + 0,278 sin(M − F) + 0,173 sin(2D − F)
r Luna = 385 000,56 − 20 905,36 cos(M) − 3 699,11 cos(2D − M)
         − 2 955,97 cos(2D) − 569,93 cos(2M)   [km]
g Sol = 357,529° + 0,98560028° × días J2000
λ Sol = 280,459° + 0,98564736° × días J2000 + 1,915° sin(g) + 0,02° sin(2g)</code></pre>
        <pre className="learn-formula"><code>distancia Sol = (1,00014 − 0,01671 cos(g) − 0,00014 cos(2g)) × 149 597 870,7 km</code></pre>
        <p>
          Los argumentos de seno y coseno se convierten a radianes. La orientación media de la
          Luna se construye aplicando giros alrededor de ejes; para la Tierra, el modelo calcula
          el ángulo horario medio de Greenwich con
          <code>GMST = 280,46061837° + 360,98564736629° × días J2000</code> y añade la
          oblicuidad terrestre. Estas fórmulas son una aproximación rápida, no las efemérides de
          navegación de una misión.
        </p>
        <p>
          Después, una rotación tridimensional coloca los ejes de la Luna (incluida su inclinación
          de 1,543°) y calcula qué coordenada lunar tiene al Sol o a la Tierra justo encima. Ese
          punto se llama <em>subsolar</em> o <em>subterrestre</em>. El cambio aparente de la
          dirección terrestre por la órbita elíptica y la inclinación lunar produce la libración
          óptica que se ve en el globo.
        </p>
        <h3>Fases: qué fracción del disco está iluminada</h3>
        <p>
          Si <code>θ</code> es el ángulo Sol–Luna–observador calculado con los vectores de
          posición, la fracción iluminada visible de la Luna es:
        </p>
        <pre className="learn-formula"><code>fracción iluminada = (1 + cos(θ)) / 2</code></pre>
        <p>
          Cerca de 1 vemos luna llena; cerca de 0, luna nueva; alrededor de 0,5, cuarto. La edad
          de fase se estima como la fracción de un mes sinódico (29,530589 días) transcurrida
          desde la elongación Sol-Luna. La Tierra vista desde la Luna usa la misma relación de
          iluminación.
        </p>
        <h3>Eclipses: dos discos que se solapan</h3>
        <p>
          Se calculan las direcciones al Sol y al cuerpo que lo tapa. El radio angular aparente
          de un cuerpo de radio <code>R</code> a distancia <code>d</code> es
          <code>α = asin(R / d)</code>. La separación angular entre centros se obtiene con el
          ángulo entre sus vectores unitarios. Con esos dos radios aparentes y esa separación,
          la web calcula el área de intersección de dos círculos y la divide por el área del disco
          solar. El resultado va de 0 (sin ocultación) a 1 (Sol tapado por completo).
        </p>
        <p>Cuando los discos se solapan parcialmente, el área compartida se obtiene con la fórmula geométrica de dos círculos:</p>
        <pre className="learn-formula"><code>A = r₁² acos((d² + r₁² − r₂²)/(2dr₁))
  + r₂² acos((d² + r₂² − r₁²)/(2dr₂))
  − ½ √((-d+r₁+r₂)(d+r₁−r₂)(d−r₁+r₂)(d+r₁+r₂))</code></pre>
        <p>En esta fórmula, <code>r₁</code> y <code>r₂</code> son radios angulares y <code>d</code> la separación angular entre centros.</p>

  </div>
</details>

      <details id="local-sky" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">03</span>
    <span className="learn-topic-label"><strong>¿Qué verías desde allí?</strong><small>La dirección del Sol y la Tierra desde el suelo</small></span>
    <span className="learn-topic-equation">cielo local</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>3. Qué se ve desde el suelo lunar</h2>
        <p>
          Para responder “¿en qué dirección está el Sol?” se resta la posición del observador a
          la del astro. El resultado se proyecta sobre tres direcciones perpendiculares: Este,
          Norte y Arriba. En la web esas proyecciones se llaman <code>E</code>, <code>N</code> y
          <code>U</code>.
        </p>
        <pre className="learn-formula"><code>distancia ρ = √(E² + N² + U²)
elevación = asin(U / ρ)
azimut = atan2(E, N), normalizado a 0°…360°
Este = 90° · Sur = 180° · Oeste = 270°</code></pre>
        <p>
          La elevación dice cuántos grados está el objeto sobre el horizonte. El azimut da la
          dirección horizontal, empezando en el norte y avanzando hacia el este. <code>atan2</code>
          se usa porque distingue correctamente los cuatro cuadrantes.
        </p>
        <p>
          El Sol y la Tierra tienen tamaño aparente, no son puntos. Su semidiámetro angular se
          calcula con <code>α = asin(R / ρ)</code>. El borde inferior se aproxima como
          <code>elevación − α</code>; el disco empieza a salir cuando la elevación del centro
          supera <code>−α</code>. En el cálculo de luz del perfil, la fracción sobre el horizonte
          se aproxima linealmente como:
        </p>
        <pre className="learn-formula"><code>fracción sobre horizonte = clamp((elevación + α) / (2α), 0, 1)
luz local = fracción sobre horizonte × (1 − fracción solar eclipsada)</code></pre>
        <p>
          Es una aproximación por altura del disco, no el área exacta del segmento circular. La
          comprobación de visibilidad del cálculo de efemérides es booleana: considera visible el
          astro si su borde superior supera el horizonte ideal.
        </p>
        <p>
          Para una serie de fechas, se repite el cálculo en instantes separados por el intervalo
          elegido. Una fracción de tiempo iluminado se estima contando o promediando esas
          muestras. Más muestras representan mejor los cambios rápidos; una serie muy espaciada
          puede saltarse amaneceres, puestas de Sol o eclipses breves.
        </p>
        <p>
          En la planificación de estancia, los días se cuentan incluyendo las fechas inicial y
          final. La web toma entre 2 y 12 muestras de la estancia, calcula la iluminación media
          de la Luna y deriva un pequeño indicador
          <code>round((iluminación media − 0,5) × 12)</code>. Es un indicador de fase para la
          interfaz, no energía eléctrica disponible en los paneles.
        </p>

  </div>
</details>

      <details id="terrain" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">04</span>
    <span className="learn-topic-label"><strong>¿Cómo se vuelve paisaje un mapa?</strong><small>Alturas, cráteres y pendientes</small></span>
    <span className="learn-topic-equation">relieve · inclinación</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>4. Relieve, pendientes y mapas</h2>
        <p>
          Un DEM (modelo digital de elevación) es una cuadrícula: cada píxel contiene una altura.
          Para la escena de Apollo 17, la altura de cada vértice de la malla es la elevación del
          DEM menos la elevación del centro del recorte, de modo que el punto de observación
          quede cerca de altura cero.
        </p>
        <p>
          La superficie lunar curva. Sobre una zona pequeña se corrige la aproximación plana con
          la caída de una esfera respecto a su plano tangente:
        </p>
        <pre className="learn-formula"><code>caída ≈ − (Este² + Norte²) / (2 × radio lunar)
altura del vértice = altura DEM relativa + caída</code></pre>
        <p>
          Esta es una aproximación local de la curvatura esférica, adecuada para construir el
          suelo cercano; no sustituye a un modelo geodésico completo. La textura se coloca usando
          coordenadas UV. En un mapa equirectangular, la longitud se convierte en la posición
          horizontal y la latitud en la vertical.
        </p>
        <pre className="learn-formula"><code>latitud° ≈ latitud sitio° + (Norte / radio lunar en m) × 180/π
longitud° ≈ longitud sitio° + (Este / (radio lunar en m × cos(latitud sitio))) × 180/π</code></pre>
        <h3>Cómo se calcula la pendiente</h3>
        <p>
          La pendiente compara cuánto cambia la altura con la distancia hacia el este y hacia el
          norte. Si esas derivadas son <code>∂h/∂E</code> y <code>∂h/∂N</code>, entonces:
        </p>
        <pre className="learn-formula"><code>pendiente = atan(√((∂h/∂E)² + (∂h/∂N)²))
pendiente en grados = pendiente en radianes × 180 / π</code></pre>
        <p>
          El pipeline calcula esas diferencias a partir del DEM LOLA. El mapa de relieve global
          de la Luna también guarda las dos componentes del gradiente en los canales rojo y verde;
          el shader las decodifica y cambia la normal de iluminación. Así se simulan pequeñas
          sombras de cráteres sin convertir cada detalle del mapa en geometría.
        </p>
        <p>
          Una textura de color describe apariencia; un DEM describe altura; un mapa de gradientes
          describe inclinación local. Son productos diferentes. Para decidir si el Sol queda
          tapado por una montaña hace falta además recorrer el perfil del terreno desde el
          observador y comparar su ángulo con el del Sol en cada azimut. El cálculo de cielo local
          usado en la puntuación actual todavía toma un horizonte ideal y no hace ese raycast de
          horizonte local.
        </p>
        <p>
          En la escena de superficie, el Sol y la Tierra se ponen a una distancia visual fija de
          5 km en la dirección de azimut y elevación calculada. Esa distancia es una escala de
          dibujo, no la distancia física. El tamaño aparente se conserva aproximadamente para
          que ambos discos se vean con una escala angular razonable.
        </p>

  </div>
</details>

      <details id="scores" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">05</span>
    <span className="learn-topic-label"><strong>¿Qué lugar conviene más?</strong><small>Luz, comunicación, pendiente y coste</small></span>
    <span className="learn-topic-equation">comparar lugares</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>5. Puntuación de los lugares y capas del mapa</h2>
        <p>
          La tarjeta de idoneidad combina cuatro puntuaciones de 0 a 100: iluminación,
          comunicación directa con la Tierra, seguridad por pendiente y coste de velocidad
          (Δv). Con los pesos iniciales de la interfaz —30, 25, 30 y 15— se calcula una media
          ponderada:
        </p>
        <pre className="learn-formula"><code>idoneidad = Σ(puntuaciónᵢ × pesoᵢ) / Σ(pesos)
riesgo = 1 − idoneidad / 100</code></pre>
        <p>
          Un total de 80 o más se etiqueta como riesgo bajo; de 60 a 79, moderado; por debajo de
          60, alto. Si cambias los pesos, cambia cuánto influye cada criterio, pero no cambia la
          órbita ni el terreno.
        </p>
        <p>Los componentes se actualizan así:</p>
        <ul>
          <li><strong>Sol:</strong> se toman ocho muestras durante la estancia o ventana, se promedian las fracciones iluminadas y se mezclan con la puntuación base: <code>0,55 × base + 0,45 × porcentaje de Sol</code>.</li>
          <li><strong>Tierra:</strong> se promedia qué muestras tienen la Tierra visible y se combina al 50 % con la base.</li>
          <li><strong>Pendiente:</strong> si se proporciona la pendiente máxima tolerada por el vehículo, el ajuste es <code>(pendiente máxima − 12°) × 1,5 × max(0,25, (100 − base) / 30)</code>.</li>
          <li><strong>Δv:</strong> se resta a la base <code>25 × penalización Δv</code>. La penalización por distancia lunar compara la distancia calculada con 384&nbsp;400 km.</li>
          <li><strong>Estancia larga:</strong> una estancia de más de 14 días en un sitio no polar resta <code>2,2 puntos por día extra</code>, con tope de 28.</li>
        </ul>
        <p>
          Al final cada componente se limita al intervalo 10–99. Las puntuaciones base por sitio
          están marcadas en el código como perfiles provisionales. Por tanto, el resultado es un
          índice útil para comparar escenarios dentro de la demo; no es una certificación de
          seguridad de aterrizaje.
        </p>
        <h3>La capa de riesgo dibujada sobre el globo</h3>
        <p>
          La capa coloreada en 3D utiliza otra receta, independiente de la tarjeta. Normaliza
          pendiente, visibilidad aproximada de la Tierra e iluminación aproximada, y combina:
        </p>
        <pre className="learn-formula"><code>riesgo del píxel = clamp(0,38 × pendiente
                  + 0,32 × (1 − visibilidad Tierra)
                  + 0,30 × (1 − iluminación), 0,05, 0,96)</code></pre>
        <p>
          La iluminación de cada píxel parte del producto escalar entre la dirección del lugar y
          la dirección subsolar —equivale al coseno del ángulo central—. La visibilidad de la
          Tierra también se aproxima suavizando el producto entre la dirección local y la
          subterrestre. En ambos casos se usa la curva cúbica
          <code>t² × (3 − 2t)</code>, donde
          <code>t = clamp((x − inicio) / (final − inicio), 0, 1)</code>; así se evita un borde
          brusco. Para el Sol, <code>x</code> se suaviza entre −0,05 y 0,28; para la Tierra, entre
          −0,14 y 0,14.
        </p>
        <pre className="learn-formula"><code>S = smoothstep(producto lugar·subsolar, −0,05, 0,28)
iluminación = clamp(S × (1 − 0,18 pendiente − 0,32 max(0, bolsillo oscuro))
                    + 0,05 × factor polar, 0,04, 0,98)
pendiente normalizada = clamp(pendiente en grados / 12, 0,04, 0,98)</code></pre>
        <p>
          El riesgo final se recorta a <code>0,05…0,96</code> para colorear el mapa. Si no hay
          gradientes LOLA, la pendiente se sustituye por una fórmula de regiones, crestas y ruido
          sintético.
        </p>
        <p>
          El color de elevación sintético usa la expresión
          <code>clamp(0,54 − 0,28·maria − 0,36·SPA + 0,18·(1 − visibilidad Tierra) + 0,16·(ruido − 0,5), 0,02, 0,98)</code>.
          “Maria”, “SPA” (cuenca Aitken del Polo Sur) y “ruido” son patrones creados para la
          visualización; esa expresión no lee alturas LOLA.
        </p>
        <p>
          En ese mapa, “visibilidad de la Tierra” se suaviza alrededor del borde del disco lunar;
          “iluminación” usa la posición subsolar, una penalización aproximada por pendiente y un
          patrón de sombras polares. Cuando no hay gradiente LOLA, la pendiente usa un patrón
          sintético. La capa llamada “elevación” en ese mapa es también una composición visual
          sintética; no se debe interpretar como lectura del DEM. El mapa de pendiente de la Luna
          y el terreno Apollo 17 sí pueden usar los datos LOLA cargados.
        </p>

  </div>
</details>

      <details id="trajectory" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">06</span>
    <span className="learn-topic-label"><strong>¿Cómo sería el viaje?</strong><small>Del despegue al descenso lunar</small></span>
    <span className="learn-topic-equation">viaje por etapas</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>6. Lanzamiento y viaje a la Luna</h2>
        <h3>Velocidad orbital y empuje de salida</h3>
        <p>
          Para una órbita circular alrededor de un cuerpo con parámetro gravitatorio
          <code>μ = G × masa</code>, la velocidad orbital es:
        </p>
        <pre className="learn-formula"><code>v circular = √(μ / r)</code></pre>
        <p>
          Para estimar la salida de una órbita terrestre y dirigirse hacia la distancia de la
          Luna se usa también la ecuación vis-viva, que relaciona la velocidad con la distancia
          al foco <code>r</code> y el semieje mayor <code>a</code>:
        </p>
        <pre className="learn-formula"><code>v² = μ × (2/r − 1/a)
Δv de salida ≈ v transferencia en perigeo − v circular</code></pre>
        <p>
          <code>Δv</code> (delta-v) es el cambio de velocidad que el motor debe proporcionar.
          No es la velocidad final de la nave: es una medida del esfuerzo propulsivo requerido.
        </p>
        <h3>La trayectoria completa</h3>
        <p>
          El planificador construye cinco tramos: ascenso a órbita de aparcamiento, espera en esa
          órbita, transferencia Tierra-Luna, inserción en órbita lunar circular de unos 100 km y
          descenso propulsado hasta el lugar elegido. Durante la transferencia se integra el
          movimiento en un marco inercial. La aceleración incluye la gravedad terrestre y la
          lunar, con el término indirecto que aparece porque el origen está centrado en la
          Tierra:
        </p>
        <pre className="learn-formula"><code>a = −μE r / |r|³
    + μL [(rL − r) / |rL − r|³ − rL / |rL|³]</code></pre>
        <p>
          <code>r</code> es la posición de la nave y <code>rL</code> la de la Luna. La ecuación
          diferencial se integra con Dormand–Prince 4/5: un método numérico que compara dos
          aproximaciones en cada paso y lo acorta o alarga para controlar el error.
        </p>
        <p>
          Luego un método de Newton ajusta tres incógnitas —el impulso de salida, el giro del
          plano orbital y el instante del impulso— para que la nave pase por el punto de máxima
          aproximación lunar a la altura objetivo. En palabras sencillas: prueba una trayectoria,
          mide cuánto falla y corrige los parámetros usando cómo cambia el error al mover cada
          parámetro.
        </p>
        <p>
          La inserción en órbita lunar usa la velocidad circular <code>√(μL/r)</code>. La curva
          dibujada para el descenso es una interpolación cúbica de Hermite que conecta posición y
          velocidad iniciales y finales; a partir de su aceleración se estima el Δv de frenado.
          Es una trayectoria de planificación, no una simulación completa de motor, navegación,
          atmósfera o control de vuelo.
        </p>
        <p>
          La órbita circular lunar se recorre con velocidad angular
          <code>ω = √(μL/r³)</code>. El instante de inicio del descenso se busca muestreando
          posibles pasadas y refinando el cruce con bisección. El Δv mostrado por el solver suma
          el impulso translunar, la inserción en órbita lunar y el frenado de descenso; el ascenso
          terrestre dibujado no se suma a esa cifra.
        </p>

  </div>
</details>

      <details id="vehicle" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">07</span>
    <span className="learn-topic-label"><strong>¿Qué puede llevar la nave?</strong><small>Empuje, combustible y carga útil</small></span>
    <span className="learn-topic-equation">masa · empuje</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>7. Combustible y capacidad del vehículo</h2>
        <p>
          El combustible necesario se estima con la ecuación ideal del cohete de Tsiolkovski.
          El impulso específico <code>Isp</code> mide la eficiencia del motor y <code>g₀</code>
          es la gravedad estándar. Su producto es la velocidad efectiva de escape:
        </p>
        <pre className="learn-formula"><code>ve = Isp × g₀
m₀ / mf = exp(Δv / ve)
combustible usado = m₀ − mf
Δv máximo = ve × ln(m₀ / masa seca)</code></pre>
        <p>
          <code>m₀</code> es la masa inicial (masa seca más propelente) y <code>mf</code> la
          masa ideal tras consumirlo. En el cálculo, la masa seca incluye la carga útil añadida.
          La comprobación de viabilidad compara el propelente
          calculado y el Δv requerido con los límites del vehículo seleccionado. No incluye
          reservas, pérdidas detalladas de motor ni todos los consumibles de una misión real.
        </p>
        <p>
          En el selector de vehículos, la relación empuje-peso al despegue es
          <code>TWR = empuje / (masa × g₀)</code>. Si TWR es 1, el empuje iguala el peso; para
          despegar verticalmente tiene que ser mayor que 1. La aceleración neta inicial se estima
          con <code>a = empuje / masa − g₀</code>.
        </p>
        <p>
          El margen de carga lunar es una estimación sencilla: cualquier masa añadida por encima
          de la masa nominal se resta de la carga útil de referencia. Una masa menor no aumenta
          automáticamente la capacidad estimada.
        </p>

  </div>
</details>

      <details id="rendering" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">08</span>
    <span className="learn-topic-label"><strong>¿Cómo cobra vida la escena?</strong><small>Estrellas, escalas y animación</small></span>
    <span className="learn-topic-equation">datos → imagen</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>8. Cómo se dibuja la escena 3D</h2>
        <p>
          La escena convierte posiciones astronómicas en posiciones de cámara y malla mediante
          cambios de ejes, escalado y cuaterniones. Un cuaternión representa una orientación 3D
          sin los bloqueos de giro de los ángulos de Euler. Para una posición entre dos muestras
          orbitales, la vista puede interpolar la dirección con <em>slerp</em> (interpolación
          esférica) y la orientación con una interpolación de cuaterniones. Eso hace suave la
          animación; no añade precisión a los datos de origen.
        </p>
        <p>
          El catálogo Gaia se dibuja como direcciones en una esfera celeste. Las coordenadas
          cartesianas de cada estrella se normalizan a longitud uno y se multiplican por el radio
          visual de la cúpula. La magnitud aparente <code>m</code> modula el brillo con una ley
          proporcional a <code>10^(−0,4 × (m − 1))</code>; su color catalogado se convierte de
          sRGB a luz lineal antes de renderizar.
        </p>
        <p>
          La banda difusa de la Vía Láctea se genera con ruido y una dirección de plano galáctico;
          las galaxias en forma de sprite se colocan en direcciones predefinidas. Son recursos
          artísticos para completar el cielo, no una reconstrucción fotométrica del cielo desde
          la Luna. El color de la Tierra, nubes, halo solar, rocas y partículas también dependen
          de texturas, materiales y luces, además de las posiciones calculadas.
        </p>
        <p>
          La cúpula de estrellas se dibuja con un radio visual finito, pero sus distancias reales
          no se representan a escala. Su función es mantener las direcciones celestes estables
          alrededor de la cámara mientras se gira.
        </p>
        <p>
          La animación del plan recorre la trayectoria por su parámetro de progreso; el botón de
          reproducción avanza ese progreso a una velocidad visual fija. Sirve para recorrer el
          viaje en pantalla y no funciona como un reloj de misión en tiempo real.
        </p>

  </div>
</details>

      <details id="gyro" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">09</span>
    <span className="learn-topic-label"><strong>Mira alrededor con tu móvil</strong><small>Giroscopio o movimiento del dedo</small></span>
    <span className="learn-topic-equation">móvil → mirada</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>9. Giroscopio y control con el dedo</h2>
        <p>
          El navegador entrega los ángulos de orientación <code>alpha</code>, <code>beta</code> y
          <code>gamma</code> a partir del conjunto de sensores del móvil; no es una lectura cruda
          de un único giroscopio. La web los convierte de grados a radianes, compone los giros en
          el orden de ejes adecuado, corrige qué lado del teléfono mira a la cámara y aplica el
          giro de la pantalla. El resultado se convierte en un cuaternión unitario <code>q</code>.
          La orientación inicial se guarda como referencia:
        </p>
        <pre className="learn-formula"><code>giro relativo = inversa(q referencia) × q actual</code></pre>
        <p>
          Así el primer encuadre se convierte en el “centro” de la vista; mover el móvil después
          rota la cámara sin trasladar a la persona. La cámara está a una altura visual de 1,7 m.
          El sensor requiere un contexto seguro (normalmente HTTPS) y, en algunos iPhone, permiso
          solicitado tras tocar un botón.
        </p>
        <p>
          Si no hay giroscopio, el control de puntero o táctil cambia el azimut y la elevación al
          arrastrar el dedo: horizontalmente cambia el giro izquierda-derecha y verticalmente la
          inclinación arriba-abajo. La inclinación está limitada aproximadamente a ±86° para
          evitar que la cámara dé la vuelta. Ninguno de estos dos controles mueve la posición del
          observador; para caminar hace falta un control de desplazamiento aparte.
        </p>
        <pre className="learn-formula"><code>giro horizontal = giro anterior − 0,004 × desplazamiento horizontal en píxeles
inclinación nueva = clamp(inclinación anterior − 0,004 × desplazamiento vertical, −1,5, +1,5) rad</code></pre>

  </div>
</details>

      <details id="limits" className="learn-topic">
  <summary className="learn-topic-summary">
    <span className="learn-topic-number">10</span>
    <span className="learn-topic-label"><strong>¿Qué es un dato y qué es una aproximación?</strong><small>Lo medido, lo calculado y lo visual</small></span>
    <span className="learn-topic-equation">fuentes · límites</span>
    <span className="learn-topic-toggle" aria-hidden="true"></span>
  </summary>
  <div className="learn-topic-content">
    <h2>10. Qué es dato y qué es aproximación</h2>
        <div className="learn-table-wrap">
          <table className="learn-table">
            <thead><tr><th>Parte</th><th>Qué calcula o usa</th><th>Límite que conviene conocer</th></tr></thead>
            <tbody>
              <tr><td>Globo lunar</td><td>Mosaico de color y mapa de gradientes LOLA cargados por el pipeline.</td><td>El gradiente ilumina visualmente el relieve; no es una malla DEM de detalle en cada píxel.</td></tr>
              <tr><td>Terreno Apollo 17</td><td>Vértices a partir de elevaciones locales; ortoimagen como color.</td><td>La curvatura local se aproxima con una fórmula de esfera.</td></tr>
              <tr><td>Fases, cielo y perfiles</td><td>Modelo analítico de baja precisión con elementos medios y términos periódicos.</td><td>La propia implementación lo describe como modelo aproximado; el cielo local de puntuación usa horizonte ideal.</td></tr>
              <tr><td>Trayectoria</td><td>Efeméride DE440 interpolada dentro de la cobertura del fichero; modelo astronómico aproximado fuera de ella.</td><td>Ascenso y descenso incluyen curvas de Hermite; no equivalen a una simulación completa de misión.</td></tr>
              <tr><td>Puntuaciones de sitio</td><td>Muestras de cielo, perfiles base, pesos editables y ajustes heurísticos.</td><td>Las bases se etiquetan como provisionales en el código; el índice no es un dictamen de seguridad.</td></tr>
              <tr><td>Cielo profundo</td><td>Direcciones, magnitudes y colores de Gaia; sprites de galaxias y banda galáctica generada.</td><td>Parte de la nebulosidad y de las galaxias es decorativa y se exagera para la experiencia visual.</td></tr>
            </tbody>
          </table>
        </div>
        <p className="learn-closing">
          La regla práctica es separar <strong>posición</strong> (dónde está un objeto),
          <strong> geometría</strong> (qué ángulo o relieve tiene), <strong>índice</strong> (cómo
          se comparan opciones) y <strong>renderizado</strong> (cómo se pinta en pantalla). Así
          se puede disfrutar de una escena cinematográfica sin confundir un efecto visual con una
          medición lunar.
        </p>

  </div>
</details>
      </div>
    </div>
  );
}

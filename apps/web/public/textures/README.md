# Texture sources

- `moon-color-4k.webp`: NASA Scientific Visualization Studio CGI Moon Kit,
  2019 LROC WAC global color map (`lroc_color_poles_4k.tif`), converted from
  TIFF to WebP for the browser. Source and credits:
  <https://svs.gsfc.nasa.gov/4720/>.
- `moon-elevation-16.png`: the same NASA CGI Moon Kit's 16-pixel-per-degree
  LOLA elevation raster (`ldem_16_uint.tif`), converted to an 8-bit grayscale
  browser bump map. The source is half-meter integer data; the browser texture
  conversion reduces its height precision and the global grid is far too coarse
  to model rocks or footprints near the camera.
- `earth-clouds-nasa.jpg`: NASA/Goddard Scientific Visualization Studio's
  equirectangular Earth image for *LARGEST*, using Blue Marble Next Generation
  and a global cloud composite. NASA notes the cloud image was art-directed for
  that production: <https://svs.gsfc.nasa.gov/3615/>.
- `earth-blue-marble.jpg`: NASA Blue Marble Next Generation January cloud-free
  Earth base map. Source:
  <https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/>.

The `/explore` scene uses the clouded Earth composite. Gaia is not a texture
image: `@lunar/firstperson` plots Gaia DR3 catalog stars as colored 3D points.

The `esqueleton-point` site also loads `moon-site04/albedo-8k.jpg`,
`height-8k.jpg`, and `normal-4k.jpg` from the supplied Gaia Sky pack. Its
foreground uses a 4 km crop of `Site04_final_adj_5mpp_surf.tif` at 5 m/pixel;
a 50 m/pixel ring extends that measured terrain to 12 km for the horizon.
The foreground material adds fine-scale regolith color detail to keep the
global map from looking soft at this south-pole location.

`apollo17/` is the Taurus–Littrow surface package. It contains the LROC NAC DTM
at 5 m/pixel, a 100 m/pixel outer horizon tile, and a local color tile resampled
from the NASA SVS Apollo 17 orthomosaic; where that orthomosaic crop does not
cover the full 4 km tile, the LROC global color map fills the margins. The
Station 1 Apollo panorama is included as a visual reference, not as a 360°
environment texture. Sources: [LROC Apollo 17 DTM](https://data.lroc.im-ldi.com/lroc/view_rdr_product/NAC_DTM_APOLLO17),
[NASA SVS Apollo 17 landing site](https://svs.gsfc.nasa.gov/4302/).

`sky-galaxy/` contains the Gaia Sky billboard sprites (`blb-*` and `irr-*`)
copied from `pipeline/raw/default-data/galaxy/sprites/`. The immersive sky
combines these with a procedural Milky Way dust band and the Gaia DR3 star
catalog; the sprites are scenic deep-sky accents, not separate measured maps.

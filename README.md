# DEEPscope Spherical Viewer for deep planetary interiors

DEEPscope is a browser-based Three.js viewer for three-dimensional spherical-dynamo
and convection simulations. It includes converters for:

- the Leeds Spherical Dynamo code;
- XSHELLS through `pyxshells`;
- MagIC `G_#.TAG` and `G_ave.TAG` graphic files through MagIC's `MagicGraph`
  reader;
- Calypso merged ASCII/binary spectral restarts (`*.fst` / `*.fsb`, also
  native gzip) with their matching grid controls;
- QuICC/EPMDynamoCode spherical HDF5 spectral states: full-sphere `WLFl`/`WLFm`
  and spherical-shell `SLFl`/`SLFm` ordering;
- Rayleigh `Spherical_3D` outputs and single- or multiple-domain version-2 Chebyshev checkpoints
  (see [Rayleigh converter and public example](RAYLEIGH_CONVERTER.md));
- ASPECT three-dimensional spherical mantle volumes in VTU/PVTU/PVD format
  (see [ASPECT converter](ASPECT_CONVERTER.md));
- StagYY legacy binary spherical Yin–Yang mantle volumes
  (see [StagYY converter and public datasets](STAGYY_CONVERTER.md)).

For complete download, extraction and conversion commands for the selected
Rayleigh and MagIC datasets, see [the public examples guide](EXAMPLES_DOWNLOAD_AND_CONVERSION.md).

Open the hosted viewer at
[the DEEPscope viewer](https://ludhovik.github.io/DEEP/), or run it locally
with Vite. Local datasets are read in the browser and are not uploaded.

## What the viewer can display

- CMB and ICB fields;
- a spherical surface at any radius;
- two equatorial and two meridional slices;
- positive and negative isosurfaces with colour/value legends;
- magnetic slices and isosurfaces inside a resolved inner core;
- internal and exterior magnetic field lines, including tubes with diameter proportional to magnetic energy;
- Sun, Earth, Mars, Ganymede, Jupiter, Saturn, Mercury, Venus, Enceladus and Moon images,
  plus Rodinia at 1 billion years ago, NASA lava-world and Proxima b artwork, and the Bennu mosaic, or
  an available extrapolated radial magnetic field;
- two datasets on independent spherical grids, including a mantle–core composite
  with explicit relative radii;
- time sequences with playback, preloading, and bounded memory caching;
- PNG, PDF, WebM, and PNG-sequence output;
- transferable view-state codes.

Each display has independent field, range, colour map, and opacity controls.
The appearance panel also provides a selectable background colour and a
two-endpoint custom colour map. The title, legend, and quick-export boxes can
each be hidden, collapsed, placed at a preset location, dragged, or resized in
the viewport.

## Local view commands

Open **View commands** at the bottom of the viewer after loading a dataset.
Type a command and press **Enter** or **Apply**; **Shift+Enter** inserts a line
break. **Examples** provides editable commands. Autocomplete suggests commands,
loaded field names, setting names, palettes and isosurface colours as you type.
Use **↑/↓** to highlight, **Tab** or a click to insert; **Enter** accepts a
highlighted suggestion, otherwise it applies the typed command. **Escape**
dismisses suggestions. Suggestions fill text without executing it, and all
matching runs locally. Autocomplete operates on the last action and preserves
preceding semicolon-separated commands and paired levels/colours. This is a local JavaScript
interpreter with a defined vocabulary, not an online AI service: it requires
no account, API key, worker or paid hosting and works on GitHub Pages. Commands
are not sent anywhere; remote dataset files still use the usual loading path.

Examples:

```text
Show meridional ur, equatorial Br, CMB Br, and open one northern octant
Show meridional 2 temperature from dataset 2
Change the meridional field to Tanomaly
Show Br at radius 0.7 with -1 and +1 using viridis
Set radial colourbar to blue-white-red
Show Mollweide Br
Set camera azimuth to 45
Show isosurface of ur at -100
Remove field lines; show isosurface of ur at +100 and -100 in blue and red
Open northern octant between 0 and 90 degrees
Set all colour scales to minmax
Hide field lines and show time
Close sphere
Reset view
Undo
```

Supported display shortcuts include meridional and equatorial cuts 1/2, CMB,
ICB, radial surfaces, Mollweide maps and isosurfaces. All fields in the loaded
datasets are discovered automatically, with surface-only fields restricted to
compatible displays. Use the exact field name from the controls or aliases such as
`temperature`, `radial velocity` and `radial magnetic field`. An unqualified
field uses dataset 1 when available; append `from dataset 2` to select the
second dataset explicitly. Setting a meridional field links both halves;
independent halves are also accessible through **All settings**; explicitly
setting a left-half option enables independent sides. Visibility
commands also support `axes`, `time` and `field lines`. Colour-scale commands
support `minmax` and `symmetric` (the latter applies to surfaces and cuts).
`with -1 and +1` sets a manual colour range. Append `using viridis` (or another
available palette) to select its colour map, or use `set radial colourbar to
viridis`. `set radial range to -1 and +1` changes the range without changing its
field. Minimum must be less than maximum. Palette choices match the viewer.

**All settings** is a searchable catalogue generated from the viewer controls.
It includes camera, clipping, individual cut halves, field lines/tubes,
isosurface colour and opacity, planet images, lighting, legends, time/map
floaters, radius alignment, phi-average definitions and export options. Choose
a setting and value, then **Use command** to insert a validated command for
**Apply**. This edits view settings; loading, playback and exporting remain
explicit actions using their existing buttons. No arbitrary JavaScript runs.

The general syntax is `set "Folder / Control name" to value`. Full names avoid
ambiguities such as several controls called “Opacity”. For example,
`set camera azimuth to 45`, `set planet image to Jupiter`, or
`set negative isosurface colour to blue`. Use quoted text to preserve its case,
commas and the word “and”. For a phi-average output, first enable the calculator
count, then select its source/mode and use the newly available field. All
settings refreshes its choices after each applied command.

Isosurface commands accept signed values, zero and scientific notation, for
example `show isosurface of ur at -1e2`. A single level shows only that level;
use `show isosurface ur at -100 and show isosurface ur at 100` for a pair.
The compact form `show isosurface of ur at +100 and -100 in blue and red`
assigns colours in the written order: +100 is blue, −100 is red. Reversing the
level order reverses that assignment. A single colour applies to both levels;
hex colours such as `#3366cc` are accepted. `remove field lines` is equivalent
to `hide field lines`. These instructions can be combined with semicolons.
Both levels must use the same field; the viewer supports at most one negative
and one nonnegative level. Append `from dataset 2` for a secondary volume field.
Use `hide isosurfaces` to hide them. If no triangles are found at the requested
level, feedback suggests another value or checking clipping. Opaque outer
surfaces can obscure an existing isosurface; use `hide CMB` to expose it.

Radius is expressed as `r/ro` using the same reference as the radial-surface
control, not kilometres; the selected field must cover that radius.

An octant opening hides one northern or southern sector of the clipped outer
surface, spanning 90° longitude and one hemisphere. Without a longitude, the
command chooses the camera-facing longitude quadrant. Explicit longitude
intervals run in the increasing-longitude direction and must span 90°.
The meridional planes are aligned with the opening edges; at least one is
shown. This changes surface clipping, not the volume data or the field lines.
Feedback reports the chosen interval and all requested settings. **Close
sphere** disables surface clipping without hiding cuts.

Unknown instructions or unavailable fields reject the entire command before
changing the view. Commands refresh cuts and colourbars through the saved-view
loading path; a failed update attempts to restore the previous view. **Undo**
and **Redo** share the view history with the GUI, camera and named views (up to
50 states). Pause playback before using history. History survives frame changes
and keeps the current frame; it resets when opening/reloading a dataset or
changing the secondary dataset/label. A new edit after Undo clears the redo path.
**Reset view** (button or command) restores the view actually applied when the
primary dataset was opened: its `view.DTV2` when successfully loaded, otherwise
the default dataset view. It restores camera and display/radius settings,
retains the currently loaded datasets and sequence frame, and pauses playback.
Undo can reverse a reset. Reloading a dataset captures a new initial view.
The command box is not part of PNG/PDF/video exports. Free-form conversation is
not supported: use display shortcuts or the generated setting commands.

## Named views, undo/redo and comparison

Undo/Redo sits at the top of **Controls**, outside all folders. Named views and
comparison are under **Controls → Views & comparison**. These tools use the existing field
selectors and normalised camera coordinates; they do not assume an Earth core,
a magnetic field, a particular converter, or a specific spherical grid.

- **Undo / Redo** restores camera (including roll), field choices, cuts,
  palettes, limits and other view settings. A drag is grouped after it settles.
  Use **Ctrl/Cmd+Z**, **Ctrl/Cmd+Shift+Z**, or **Ctrl+Y** when focus is outside
  a text/number input. Native text undo is preserved. Dataset sources and the
  current sequence frame are not changed. Open control folders stay open.
- **Save new view** stores a named appearance in this browser. **Update selected**,
  **Rename**, **Delete**, **Export views** and **Import views** manage it. Export
  a JSON backup for another browser/computer; clearing site storage removes local
  presets. Import merges names without overwriting existing views. No data
  volumes, folder paths or physical radius mappings are stored in named views.
- **Restore field selections** is optional when loading a preset. Leave it on
  to restore the saved variables/φ-calculator definitions; an unavailable
  displayed variable rejects the restore rather than silently substituting
  another field. Turn it off to reuse the appearance with the current fields
  and φ calculations—for example, when switching between a mantle, core or
  gas-giant dataset. Numerical colour limits retain their saved values, so use
  limits appropriate to the new field's units.
- **Side-by-side comparison** opens `compare.html` in a new tab. Pane **A**
  receives the current dataset, frame and appearance. Open another dataset in
  **B** using its dataset chooser (select the same source to compare frames). Each pane has
  independent controls, history, grids, φ calculations, caches and named-view
  access. Each can also contain its own primary/secondary dataset pair.

The comparison toolbar provides editable pane labels, side-by-side/stacked
layouts and these independent linking options:

| Link | Behaviour |
|---|---|
| Cameras (on initially) | Match position, target, orientation/roll and field of view in units of each primary dataset's outer radius. This compares orientation and relative geometry, not absolute planetary size. |
| Frame index (off initially) | Match the zero-based frame index. Both panes need sequences with that index. This does **not** equate physical times or interpolate between timesteps. Play one pane to drive the other. |
| Colour settings (off initially) | Match palettes, range modes, manual limits and custom palette colours for corresponding layers; field selections remain independent. Automatic min/max still depends on each pane's data. Choose matching **manual** limits when comparing the same physical quantity and units. |

**View code A → B / B → A** transfers a DTV2 view code including selected
fields, φ-calculator definitions, camera, cuts, visibility, palettes, colourbar
range modes and limits, and other appearance settings. It keeps the receiving
pane's datasets, frame and physical radius mapping. A field required by a visible
layer must exist in the receiving dataset; otherwise the transfer reports the
missing field and retains the previous view.
There are no dataset-copy buttons. The receiving pane's Undo reverses the transfer.
Manual limits retain their numerical values; check that they suit the receiving
field's units. Pause playback before transferring a view.

Comparison panes use smaller fonts, narrower panels and compact desktop controls;
narrow panes retain the drawer layout, and touch devices keep larger input targets.
The standalone viewer and exported figure sizes are unchanged.

Local files remain local: initially opening comparison shares browser file/handle
references with pane A in the same-origin comparison viewer. If the
browser cannot transfer a directory handle, select that folder directly in the
destination pane. Two viewers use separate data/GPU caches, so reduce preload
counts for large datasets. PNG/PDF/video export remains available **per pane**;
the comparison page itself is not a combined figure/video exporter. Camera,
frame and colour links do not resample one dataset onto the other's grid.

## Quick start

### Use the hosted viewer

1. Open [DEEPscope](https://ludhovik.github.io/DEEP/).
2. Select **Open local dataset folder**, **Open bundled demonstration**, or
   enter a supported public repository URL.
3. Open **Controls** in the upper-right corner.

The local-folder option grants the page read access only to the folder selected
by the user. The simulation data remain on the computer.

### Run locally

Requirements:

- Node.js 22.12 or newer;
- npm;
- Python 3.10 or newer for conversion.

```bash
git clone https://github.com/ludhovik/DEEP.git
cd DEEP
npm ci --no-audit --no-fund
npm run dev
```

Open the URL printed by Vite. For a production check:

```bash
npm run build
npm run preview
```

`npm ci` uses the exact versions in `package-lock.json`. Use `npm install` only
when intentionally updating dependencies.

## Loading data

The progress box shows the current file or calculation and includes **Cancel**.
Reads show received bytes; a percentage appears when the decoded file size is
known. Unknown or compressed download sizes use an indeterminate indicator.
The box remains accessible with the title collapsed or the opening screen visible.
Cancelling a primary dataset switch restores the preceding dataset and view;
cancelling a geometry replacement leaves the preceding geometry displayed.

Tube simplification, tube mesh construction and isosurface generation run in a
browser Web Worker. This uses the visitor's computer and needs no Cloudflare
deployment. Cancellation terminates active calculations and clears queued work;
a later request starts a fresh worker. Source arrays stay available in the
viewer cache, and geometry buffers transfer back without another full copy.
Parsing large JSON files, copying inputs and uploading meshes to the graphics
device still take time; the tube budget is not a total browser-memory cap.

### Local folder

Select a converted single-frame folder containing `metadata.json`, or a
sequence root containing `sequence.json` and `frames/`.

To replace the displayed dataset, use **Controls → Dataset → Select primary
folder**. Each selection reads the chosen folder afresh, including when files
have the same names as those in the previous folder. No page refresh is needed.
For a path or URL, edit **Primary path / URL**, then click **Load primary path**.
Replacing a secondary folder also redraws any displayed comparison fields.
If loading fails, the previous dataset and its folder access remain available.

This is the preferred way to inspect large private datasets. The browser reads
the selected files directly without publishing them.

During local Vite development, an absolute path can also be entered in the
dataset control, for example:

```text
/path/to/viewer_data
```

Browser folder selection is more portable and also works on the hosted site.

### Figshare

Paste any of these forms into the URL box:

```text
https://figshare.com/articles/dataset/RECORD_TITLE/ARTICLE_ID
https://api.figshare.com/v2/articles/ARTICLE_ID
https://doi.org/10.6084/m9.figshare.ARTICLE_ID
figshare:ARTICLE_ID
```

The public record must contain the converted files individually, including
their folder paths. Uploading only a ZIP file does not expose the files needed
for random access in the viewer.

Files can be at the record root or inside one dataset folder (including nested
wrapper folders). The viewer detects that folder and keeps both the full upload
paths and dataset-relative paths, including separate sequence-frame folders.
There is no need to move the files or reconvert the data. For example, paste
`10.6084/m9.figshare.33455986` to discover `data_LEDTF001_reversal` automatically,
or select it explicitly with `figshare:33455986/data_LEDTF001_reversal`.
If a record contains several independent datasets, specify the desired folder
using `figshare:ARTICLE_ID/folder/path`. Reopening a record refreshes its file
index and JSON manifests so changes to the published folder layout are picked up.

Figshare metadata is read directly from `https://api.figshare.com/v2/articles/ARTICLE_ID`,
just as Zenodo metadata is read from its public API. A successful direct lookup
does not contact Cloudflare. If that request fails (for example because of CORS,
a network error or an unavailable API response), the viewer tries the small
Cloudflare Worker in `cloudflare/figshare-proxy.js`. A transient network failure,
timeout, HTTP 408 or server error (HTTP 5xx) triggers one automatic direct retry
after 0.5 seconds, before trying the proxy. Other HTTP errors and malformed
record responses go straight to the fallback. Each direct metadata attempt
waits at most 15 seconds, or the shorter timeout of the requesting operation.
Cancelling a load does not start a fallback request. If both routes fail, the
loading error identifies both URLs and failures. For dataset files, the viewer also tries the published download URL first.
If the browser cannot read it (for example, a signed storage redirect lacks
CORS permission), the viewer requests the public file by ID through the same
Worker. This applies to JSON, binary fields, and saved views at any folder
depth. Recognised HTTP responses such as a direct 404 are preserved.
The Worker follows supported Figshare storage redirects server-side and streams
the bytes with CORS headers; the viewer never needs the signed URL.

Record responses bypass browser and Cloudflare caches so published
file replacements can be discovered. See [proxy deployment](GITHUB_PAGES.md#figshare-proxy)
when updating the Worker; pushing to GitHub Pages does not deploy it.

### Zenodo

Paste one of these forms:

```text
https://zenodo.org/records/RECORD_ID
https://zenodo.org/api/records/RECORD_ID
https://doi.org/10.5281/zenodo.RECORD_ID
zenodo:RECORD_ID
```

As with Figshare, the converted files must be present individually in the
record. Preserve paths such as `frames/state00001/metadata.json` when uploading
a sequence.

Root and nested-folder detection works as for Figshare; use
`zenodo:RECORD_ID/folder/path` to select one of several datasets explicitly.

### Other public web storage

A direct URL to a converted dataset root works when the server:

- exposes the real files rather than an HTML sharing page;
- preserves the folder layout;
- permits cross-origin `GET` requests from the viewer;
- supports sufficiently large downloads.

Ordinary Google Drive, Dropbox, and OneDrive folder-sharing pages do not expose
a CORS-readable directory tree and therefore cannot be used as dataset roots.
Use local folder selection, Figshare, Zenodo, or a static web/object-storage
service configured for CORS.

## Viewer controls

**Visible layers** provides linked show/hide checkboxes for boundary surfaces,
slices, magnetic field lines, isosurfaces, the planet image and Mollweide map.
Use **Edit** beside a layer to open its settings. Controls follow visibility,
field, position and colour scale; opacity and less-used styling/detail controls
are in a collapsed **Advanced** section. Independent surface sectors remain
accessible in their own section.

Field selectors include a search box that filters names and dataset prefixes.
Filtering does not change the selected field. Select a result, or use Up/Down
and Enter; Escape closes the selector. Colour-map selectors show gradient
previews beside every palette and beside the current selection.

**Reset layer** restores just that layer's settings from the initial dataset
view (`view.DTV2` when present, otherwise the default view). It retains the
camera, current frame, other layer settings, phi-calculator definitions and
shared clipping settings. Dependent geometry, such as a CMB cut linked to a
reset meridional plane, follows the restored plane. A field unavailable in the
current dataset uses the layer's current-build fallback when possible.

### Numeric controls

Sliders show their editable value beside the track on desktop and above it on
mobile, including slice height
`z / r_o`, radius and longitude. Drag the track, type a value, or use **− / +**.
Click or Tab to a slider, then use the arrow keys or mouse wheel; **Shift**
changes ten steps at a time. **Home / End** selects a slider's minimum / maximum.
In the value box, **Up / Down** adjusts the number while Left / Right moves the
text cursor. Arrow and wheel edits update the view without clicking away
(expensive operations finish on key release or a short wheel pause).
Scrolling over an unfocused control scrolls the panel without changing values.
Hover over a slider or value box for the interaction reminder.

### Camera and keyboard

Mouse controls:

- left drag: rotate;
- wheel: zoom;
- right drag: pan.

Keyboard shortcuts:

| Key | Action |
| --- | --- |
| Left / Right | Rotate azimuth by 5° |
| Up / Down | Rotate elevation by 5° |
| `I` / `O` | Zoom in / out |
| `+` / `-` | Next / previous sequence frame |

The **Point of view** panel stores distance, azimuth, elevation, target, and
field of view. **Use current mouse view** copies the current interactive camera
into those controls.

The viewer displays scene lengths in **r / r_o of the primary dataset**, with
its sampled outer radius at **1**. Secondary meshes have a separate length
conversion before this common display transform; see **Two datasets** below. Dataset coordinates, field values and converter output keep their
original units; existing bundles do not need reconversion. Camera distance and
targets also use r_o units. New view codes record that convention, while older
codes with native camera positions are converted when loaded.

### Surfaces and slices

Every CMB, ICB, radial, equatorial, and meridional display has:

- a field selector;
- min/max scaling by default, with symmetric and manual alternatives;
- a colour-map selector;
- manual minimum and maximum values;
- opacity.

Colourbars update with their successfully rendered fields; a pending or failed
replacement retains the preceding field and legend. PNG/PDF exports use that
same displayed palette and range. Saved view codes retain their explicit scale
choices, including symmetric or manual settings.

Each meridional plane displays the same field, scale, colour map and opacity on
both halves by default. Enable **Independent sides** to expose separate controls
for **Right (+s, longitude phi)** and **Left (-s, longitude phi + 180°)**,
including separate colourbars. Longitude and visibility remain common to the
plane. Old `DTV2` view codes containing only one meridional setting stay linked;
codes that already contain different half settings retain the independent view.

Open **φ-average calculator** and set **Number of outputs** from 0 to 4. For
each output, choose a **Source field** and **Calculate → φ average** or
**Fluctuation (f − ⟨f⟩φ)**. The results appear in both meridional **Field** lists
with descriptive names such as **φ1: ⟨T⟩φ**. Enable **Independent sides** to
select two different outputs on each plane, for four displayed results in total.
Each output can also be used on either plane or compared with an ordinary field.
Editing a calculator source or operation updates its dropdown label, visible
cut and colourbar. Reducing the output count returns affected selections to
their source field. Definitions and selected outputs are saved in view codes.

The calculator uses the existing `.f32` volume at the current sequence frame;
no conversion or new data files are needed. At fixed `(r, theta)`, uniform
longitude grids use the arithmetic mean, while nonuniform grids use periodic
trapezoidal weights, including the closing interval. There is no `sin(theta)`
or radial weighting. The average is independent of the displayed longitude;
a fluctuation is sampled at each half's longitude. Spherical components are
averaged component by component as stored: `⟨|B|⟩φ` differs from `|⟨B⟩φ|`.
This is an average of the exported volume resolution, not a time average or
a new spectral transform. Original field domains and values are preserved.
Reductions use compensated float64 accumulation in the existing background
worker. The small `(nr, ntheta)` means are cached by source volume and grid,
shared across outputs, and released with the source cache. Full derived
volumes are not allocated; fluctuations are evaluated only where displayed.

The CMB and planet surfaces each have their own eight-sector visibility mask,
independent of meridional and equatorial slices by default. Open **Sun / planet / moon surface**, enable **Show**, choose
**Display → Surface image**, then select **Image body**: Sun, Earth, Mars, Ganymede,
Jupiter, Saturn, Mercury, Venus (radar surface), Enceladus, Moon, Earth — Rodinia
(1 billion years ago), Early Earth (NASA lava-world analogue), Super-Earth —
Proxima b (NASA artwork), or Asteroid — Bennu (NASA/OSIRIS-REx).
**Texture longitude**, **Image
radius / outer**, and **Opacity** adjust its placement and appearance. Images
use the same closed sphere, polar caps and independent sector selection as the Earth image.

Slices interpolate field values on the stored spherical grid (including nonuniform
radial/Gauss grids and periodic longitude), then apply the colour map per pixel.
This avoids nearest-neighbour jumps in the offset **Equatorial slice 2** and
RGB triangle bands on coarse slices. Geometry reuse during sequences uses the
same interpolation weights. `--spectral-lmax` still limits the physical angular
content: viewer interpolation cannot restore removed harmonics. No reconversion
is needed for these display improvements.

At the rotation axis, the meridian halves now share a single polar value for
`ur`, `Br`, `T`, `C`, `Comp`, `Tanomaly`, `Canomaly` and their mean/fluctuation
variants. On grids without polar nodes, the viewer estimates that value from
the longitude means of the nearest two latitude rings, extrapolated linearly
in `cos(theta)`, and interpolates across the unsampled cap. This is an
approximation from the stored volume, not a spectral reconstruction; native
interior samples are unchanged. Explicit polar nodes are averaged in longitude.
Tangential components (`up`, `ut`, `Bp`, `Bt`) retain their local basis and can
reverse sign between opposite meridians. A smooth axisymmetric mean tangential
component should approach zero at the axis. To compare colours across halves,
use the same field, dataset and colour scale; a longitude-averaged radial field
should agree on both halves at every latitude. This correction also applies to
offset equatorial slices at the axis and to cached sequence recolouring.

To cut the CMB along a displayed meridional plane, open **Controls → CMB
surface** (or its dataset-specific outer-boundary name) and enable **Cut along
meridians**. Choose **Meridian cut mode → Half sphere** or **Between two
meridians**, then **Meridian cut side**. This follows the visible meridian(s)
without altering the planet map or isosurface clipping. With no visible meridian,
the CMB remains whole. Turn it off to recover the independent sector selections.

Both **CMB surface** (or the dataset's outer-boundary surface) and
**Sun / planet / moon surface** have **Surface sectors (checked = shown)**, expanded when the surface panel opens:

- Eight checkboxes select four northern and four southern sectors independently.
  Checked = shown, unchecked = removed. Each sector spans 90° of longitude and
  one hemisphere. Uncheck **North 1: 0–90°** to open one eighth of the sphere.
- **Sector rotation (deg)** rotates the eight-sector layout without moving
  any meridional or equatorial slices. The checkbox angles are relative to this
  rotation. The CMB and planet map have separate masks and rotation controls.
- All eight checked shows the whole sphere; all eight unchecked hides its mesh.
  The selection works with every meridional/equatorial slice hidden.
- **Underside colour** and **Light underside** are always visible directly in
  the surface's main folder. Changing either automatically selects **Custom
  colour**, including after loading an older view set to Original/Hidden.
  Lighting on responds to **Lighting** angle and intensity; off gives a flat
  colour. Only inward-facing fragments change; the outer image/field is retained.
- **Underside → Hidden** hides inward-facing fragments. **Original appearance**
  retains the source material's behaviour.
- **Filler colour** and **Light filler** control the separate gap-filling faces
  between the simulation boundary and planet image. These visual fillers follow
  the visible slices and are disabled when a secondary dataset supplies the mantle.

Changing the body changes the reference image only. It preserves your simulation
fields, camera, clipping and radius settings. The radius is a multiple of the
dataset's outer radius; choose the ratio appropriate to your figure. This is a
visual reference, not a physical model of that body's interior or magnetic field.
**Display → Magnetic B_r**, when available, continues to show the dataset's
extrapolated field at the radius recorded in its metadata.

The selected body is saved in copied `DTV2` codes and dataset `view.DTV2` files.
Older full view codes without a body selection use Earth. Images are bundled
with the viewer and downloaded only when selected, from the same origin as the
app. They do not use Figshare, Zenodo or the Cloudflare proxy. Source credits
follow the displayed image; a failed load leaves the previous image in place.

Venus uses a radar-derived surface image. Jupiter and Saturn show cloud patterns;
the Sun uses an illustrative solar texture. These are static visual references.
Rodinia shows tectonic blocks reconstructed at 1000 Ma from Li et al. (2008),
with the map centred on 120° E in the model's reference frame. Its outlines are
continental blocks, not reconstructed coastlines, topography or vegetation.
Early Earth uses the lava-world texture from NASA/VTAD's 55 Cancri e model,
reprojected using its published mesh and UV coordinates. This is a visual
analogue for a molten-Earth episode, not a NASA reconstruction of early Earth.
The super-Earth uses NASA/VTAD's Proxima b artwork; its surface and clouds are
speculative. Bennu uses the OSIRIS-REx mission's global PolyCam image mosaic,
credited to NASA/Goddard/University of Arizona. Selecting one does not change the sphere's shape
or set a planetary radius. Artist credits, source links, licences and processing
details are bundled with every image.
Some maps use enhanced colours or
filled coverage gaps and are intended for illustration. Source mosaics can
retain lighting differences or limited polar detail even though the sphere
geometry has no missing seam or cap. See the
[surface-image sources, licences and limitations](public/assets/surfaces/CREDITS.txt).

The bundled Earth image is a complete 2:1 latitude-longitude map from
[NASA's Blue Marble](https://svs.gsfc.nasa.gov/2915/). The longitude seam is
closed and both poles are capped. North is +z; with **Texture longitude = 0**,
Greenwich lies along +x and 90 degrees east along +y. Older versions placed
Greenwich half a turn away, so adjust a previously saved texture longitude by
180 degrees if you need its former continent orientation. Texture longitude
changes the image only; the dataset coordinates and clipping planes stay fixed.
For a sharper replacement image, use a complete equirectangular PNG such as
4096 x 2048, including both poles. See
[Earth texture requirements and credits](public/assets/README_EARTH_TEXTURE.txt).

### Custom appearance

Open **Appearance and legends** to set:

- the canvas background colour;
- the low and high endpoints of `custom-two-colour`;
- title-box visibility, collapse state, position, width, and height;
- legend visibility;
- collapsed or expanded legend state;
- legend position, width, and height;
- quick-export visibility, collapse state, position, width, and height.

Choose `custom-two-colour` in any surface, slice, Earth-field, or field-line
colour-map selector. The two custom endpoint colours are shared by all displays
using that map.

Drag the **DEEPscope**, **Legends**, or **Quick export** header to move that box.
Drag its lower-right corner grip to resize it, and click `−`/`+` to collapse or
expand it. A height of `0` in the controls restores automatic height. Positions,
dimensions, visibility, and collapse states are included in view-state codes.
Legend width and position also carry into PNG/PDF legend layout.

Dataset summaries, progress and error messages appear in the **DEEPscope title
box**. Quick export keeps its buttons and short download hint. An error or
warning adds a **⚠** button beside the title, including when the box is
collapsed; click it to expand the box and read the message. **Dismiss warning**
clears it. Unrelated progress does not hide an error; a successful retry of a
failed control task clears that task's notice. Loading a new dataset clears
previous notices. Warnings are temporary feedback and are not saved in DTV2.

### Isosurfaces and field lines

Isosurfaces support positive and negative levels, independent colours,
opacity, resolution, optional meridional clipping, and two transparency modes.
**Stable (dithered)** uses depth-aware alpha hashing so transparent components
do not disappear when the camera moves. **Smooth (may reorder)** retains
conventional alpha blending for users who prefer a grain-free image and do not
have overlapping transparent geometry.

When the converter wrote magnetic field lines, the viewer can display internal
shell lines, exterior potential/poloidal lines, or both. Lines can be coloured
by strength or CMB seed polarity, with configurable width, opacity, stride, and
range.

Enable **Magnetic field lines → Separate strides** to set **Internal stride**
and **Exterior stride** independently. For example, internal 8 and exterior 2
shows every eighth internal group and every second exterior group. A stride
of 1 shows all available groups; increasing it reduces the number displayed.
Segments belonging to one line group stay together within each region.
When the toggle is off, **Shared stride** preserves matched internal/exterior
line selections. Independent densities can intentionally display an exterior
arc without its internal continuation, or vice versa. These settings apply to
both ordinary lines and B² tubes and participate in sequence preloading/caching.
The available line count is limited by the converted trajectories.

Surface cuts, underside/filler appearance and both stride settings are stored
in `view.DTV2` and exports use the same rendered appearance. Older saved views
retain shared-stride defaults. Views without the new surface-sector keys start
with all eight sectors shown; choose and save their surface masks once. The old
meridian-linked surface clipping controls have been removed.

Choose **Magnetic field lines → Render as → B² tubes** to give each line a
three-dimensional tube whose diameter varies along its path:

```math
d(s)=\operatorname{clip}\!\left[d_{\mathrm{ref}}
\left(\frac{|\mathbf B(\mathbf x(s))|}{B_{\mathrm{ref}}}\right)^2,
d_{\min},d_{\max}\right].
```

In **B² tube diameter**, diameter values are fractions of the outer radius
`ro`. **Ref |B| (0 = auto)** sets the reference in the dataset's magnetic-field
units; zero selects the maximum available line strength across the displayed
domains, before stride selection. Set a positive reference to compare figures
or frames on the same scale. The colour map and its linear/logarithmic scale
do not change the tube diameter. Tube appearance options are included in DTV2 codes.

**Minimum / ro** can keep weak-field sections visible; **Maximum / ro** limits
very wide sections. These are display limits. With no clipping, doubling
`|B|` quadruples the diameter. **Tube sides** controls mesh detail. Increase
**Line stride** or reduce tube sides if a requested mesh exceeds the geometry
budget. Tube opacity uses stable dithered transparency, as for isosurfaces.

**Tube simplification → Simplify tubes** is on by default and can be switched
off to use every saved sample. It reduces points along each retained line,
keeping the original endpoints, pairing identifiers, strongest/weakest samples
within each continuous section, and missing-data breaks. It does not retrace
the magnetic field or change the stored dataset. Ordinary lines are unaffected.

| Simplification control | Default | Meaning |
| --- | --- | --- |
| **Shape error / ro** | `0.0005` | Maximum centreline deviation from the saved polyline, as a fraction of outer radius (`0.05%` by default). |
| **B² error (%)** | `1` | Maximum relative change in the interpolated B² profile at source samples. |

Both bounds are checked using the original cumulative arclength. The energy
comparison uses a small floor (`10⁻¹²` of the section's peak B²) near zero.
Larger error limits permit fewer points; smaller limits retain more detail.
The colour range and automatic strength reference still use the full selected
domains before thinning. All simplification options are included in DTV2.

**Tube simplification → Auto fit budget** is optional and off by default. With
**Simplify tubes** enabled, it increases the shape and B² error tolerances until
the estimated combined mesh fits the selected tube budget. Each trial starts
from the saved polylines and retains every selected line, its endpoints, pairing
identifiers, magnetic extrema and missing-data breaks.

- **Auto max shape / ro**, default `0.005`, bounds the permitted shape error
  (`0.5%` of the outer radius).
- **Auto max B² error %**, default `5`, bounds the permitted B² interpolation error.

Automatic fitting never exceeds these bounds, even if the manual tolerances are
larger. If fitting is impossible within them, it preserves the previous display
and asks for a different stride, side count, memory budget or error bounds. It
does not silently drop additional lines. The title reports the tolerances used.
Turning off **Auto fit budget** restores the manual tolerances; turning off
**Simplify tubes** uses every saved sample.

DTV2 saves the automatic mode and error bounds. The result also depends on the
session's memory budget. For a repeatable publication mesh across computers,
turn off automatic fitting and enter the reported tolerances manually, or turn
off simplification entirely.

In **Magnetic field lines → Tube memory**, **Custom limit** is off by default,
using a **192 MiB** geometry budget. Turn it on to set **Limit (MiB)** between
**32 and 2048 MiB**, for example `512`. Turning it off restores the default
without forgetting the custom value. This is a session preference: opening a
dataset or applying a DTV2 code leaves it unchanged; refreshing the page restores
the default. View codes do not contain this memory preference.

The budget checks the estimated combined shell and exterior tube geometry for
the requested view, **after stride and simplification**, before allocation.
It also applies to reused geometry and requests still loading. Raising the limit
does not rebuild an otherwise matching mesh. The title reports retained/original
point counts and the mesh estimate against the selected limit; an oversized
request leaves the previous display intact, including when lowering the limit.

This is not a cap on total browser RAM or graphics memory: source arrays,
temporary work, graphics copies, volumes and other cached views use additional
memory. The sequence/data cache has its own limit. Higher tube limits allow
larger meshes and can consume substantially more total memory. Alternatively,
increase the simplification error limits modestly, increase **Line stride**, or
reduce **Tube sides**. Reducing diameter or opacity does not reduce vertex count.

Recent converter bundles already contain `strength = |B|` at each traced
point and need no reconversion for tubes. For legacy internal lines, including
the bundled demonstration, the viewer can sample an available `Babs` volume
on the viewer grid; the status message identifies this approximation. Lines
with no usable strength array retain constant width, and tube geometry never
bridges missing-strength sections or extrapolates a volume into the exterior.

This thickness encoding follows [Aubert, Aurnou & Wicht (2008), section 2.2](https://www.ipgp.fr/~aubert/DMFIPaper.pdf).
It represents magnetic energy visually. Time-dependent DMFI anchor tracking
is not implemented; each frame retains its converter-generated line paths.

With **Line type → Both**, **Line stride** selects linked internal/exterior
lines together using their identifiers. A stride of 3 retains every third
shell line group and all of its available exterior partners, even when exterior
arcs are missing or stored in a different order. A stride of 1 shows all lines.
Older bundles without line identifiers retain independent stride selection;
new converter output already contains the pairing information. Shell lines
without an exported exterior partner remain available for display.

All six converters trace a line in Cartesian coordinates with arclength-like
parameter `s`:

```text
dx/ds = +/- B(x) / |B(x)|
```

Spherical field components are trilinearly interpolated (periodically in
longitude), transformed to Cartesian components, and integrated with
boundary-aware fourth-order Runge–Kutta steps. Boundary events are projected
exactly onto the ICB or CMB.

Inside the fluid, `B` is the field reconstructed from the simulation output.
Outside the CMB there are no imposed currents, so the converter solves
`B = -grad(V)` and `laplacian(V) = 0`. If
`Br(R,theta,phi) = sum(q_lm Y_lm)` at CMB radius `R`, then

```text
Br_lm(r)     = q_lm (R/r)^(l+2) Y_lm
Btheta_lm(r) = -q_lm (R/r)^(l+2)/(l+1) dY_lm/dtheta
Bphi_lm(r)   = -q_lm (R/r)^(l+2)/(l+1)/sin(theta) dY_lm/dphi
```

This field is divergence-free and curl-free. Leeds obtains `q_lm` from its CMB
poloidal coefficients, while XSHELLS, MagIC, Calypso, QuICC and Rayleigh analyse the physical CMB `Br`.
The SHTns spheroidal coefficient is fixed analytically to
`S_lm = -Q_lm/(l+1)`; it is no longer selected from line appearance.

In `--field-line-mode both`, every exterior line begins at the exact traced CMB
intersection stored for its corresponding internal line. Their JSON records
share a `line_id`; the exterior record also contains `paired_shell_line_id`.

From converter version 3.4, a closed exterior arc also seeds an **additional
internal branch at its returning CMB footpoint**. A regular internal seed grid
rarely includes that second point, which explains why older bundles showed
an apparently unconnected return end. The new branch integrates the actual
simulation field from the exact endpoint, in the same oriented `+B` or `-B`
direction as the exterior arc. It adds at most one internal branch per arc;
it does not recursively follow every later boundary crossing or guarantee a
complete closed loop. The internal trace can stop at the ICB, another CMB
intersection, a field null, or its step limit.

The exterior record identifies this branch with `paired_shell_return_line_id`.
A shared `line_group_id` makes **Line stride** retain or omit the original
internal line, exterior arc and return branch together. Reconversion is needed
to add return branches to existing bundles. The console and metadata report
`return_connection_counts`; an incompatible radial polarity or an unresolved
inward trace is reported without drawing an artificial connection. Using a
different harmonic cutoff for the exterior reconstruction can cause such a
boundary mismatch, particularly near a neutral line.

Positive polarity means `Br > 0` (field directed outward) at that starting CMB
footpoint, and negative means `Br < 0` (field directed inward). An exterior arc
connects one positive and one negative footpoint, so its colour describes only
the selected starting footpoint. The return branch uses the polarity of its
own CMB footpoint, so polarity colouring can change at a connected endpoint.

Exterior tracing clusters radial samples near the CMB, where higher spherical
harmonic degrees decay most rapidly. The automatic CMB step depends on the CMB
radius and retained degree; it grows with radius and shrinks again on return.
Short loops are retried with smaller steps instead of requiring an excursion
of two integration steps above the CMB. Boundary checks tolerate floating-point
roundoff while retaining the exact paired shell starting point.

`--external-rmax` is an **absolute radius in the input file's length units**.
Omitting it uses `2.5 * r_cmb`. Keep a larger value such as `40` when long arcs
are wanted: the automatic CMB step no longer grows with this outer limit.
The default `--external-closed-only` exports only arcs returning to the CMB
within that domain and the step budget. Reducing the outer limit can therefore
exclude valid long loops; a line reaching that limit is not proof of a
physically open field line. `--no-external-closed-only` also exports incomplete
traces with their termination status.

For high-degree fields or a large exterior domain, compare
`--external-nr 192` with `--external-nr 256` to check radial convergence.
This changes exterior interpolation resolution, not the volume-field grid.
If many traces report `max_steps`, increase `--line-max-steps`; the automatic
step is deliberately smaller near the CMB than in older converters.
`--line-step-size` supplies a fixed requested step for both shell and exterior
traces, subject to boundary and short-arc refinement.

The console and `metadata.json` report exterior sampling, termination counts,
and input/traced/retained/skipped seed counts. In `both` mode, shell segments
without an actual CMB intersection cannot seed a paired exterior arc, so the
two exported line counts need not match. Remaining `immediate_cmb`,
`short_arc`, or `interpolation_stop` results warrant inspection; increasing the
seed count alone does not establish convergence. Test one frame into a
separate output folder before regenerating a long sequence. Existing bundles
need reconversion to receive the corrected line coordinates.

### Two datasets: different grids or mantle and core

Load the primary dataset normally, then use **Dataset → Select secondary
folder**, or enter **Secondary path / URL** and click **Load secondary path**.
The datasets may have different `nr`, `ntheta`, `nphi` and nonuniform coordinate
arrays. Each field is sampled and drawn on its own grid; neither dataset is
resampled onto the other. Secondary fields carry the selected label, such as
`D2:T_anomaly`, in the surface, slice, isosurface, φ-average and Mollweide lists.

**Dataset → Dataset radii** controls their relative size in the viewer. Editing
a reference value updates the readouts and geometry without closing or
recreating the panel. Click the **? Earth core + mantle example** just below
the folder heading for a reference table, the Mallard/StagYY CMB alternative,
and guidance on cell-centred wall radii. The help stays open while editing
reference values and does not change any settings:

| Control | Meaning |
| --- | --- |
| Common unit (label) | Shared length unit, for example `km`; changing the label alone does not convert values. |
| Primary / Secondary native reference | Radius in that dataset's native coordinates. `0` uses its `metadata.r_outer`. |
| Primary / Secondary physical reference | Physical radius corresponding to the native reference, expressed in the common unit. |
| Primary / Secondary sampled radii | Resulting inner and outer radii of the saved data. |
| Boundary check | Whether sampled shells match, boundaries meet, or there is a radial gap/overlap. |

The mapping is **physical radius = native radius × physical reference /
native reference**. Only geometry is scaled: values, gradients, time, source
coordinates and converted files remain unchanged. Scaling preserves each
model's inner/outer radius ratio. The viewer never stretches shell thickness
to force a fit. Dimensions are an explicit user choice, not inferred from the
solver name, dataset title or selected planet image. Both physical references
default to `1`, aligning sampled outer boundaries until you specify dimensions.

**Two grids for the same shell/sphere:** use the same physical reference for
both outer boundaries (for example, `1` and `1`, or `3480` and `3480` km).
Their scaled inner radii must also agree to represent the same shell. Different
native normalizations are supported. Choose primary fields on one cut and
secondary fields on the other, or use the independent meridional halves.

**Earth mantle + core example:** load the core as primary if you want its
magnetic field lines or time sequence. Load the mantle as secondary, and set:

| Setting | Primary: core | Secondary: mantle |
| --- | --- | --- |
| Common unit | `km` | `km` |
| Native reference | Native CMB radius | Native planetary surface radius |
| Physical reference | `3480` | `6371` |

These approximate Earth radii are consistent with
[NASA/JPL Horizons Earth properties](https://ssd.jpl.nasa.gov/api/horizons.api?COMMAND=399&MAKE_EPHEM=NO&format=text).
A whole-mantle model should then have an inner/outer wall-radius ratio near
`3480/6371 ≈ 0.54623`. Inspect **sampled radii** and **Boundary check** before
using the composite scientifically. If the mantle aspect ratio differs, the
viewer reports the mismatch; changing scale alone cannot match both walls.
For another planet, enter that planet/model's own radii in the same unit.

For cell-centred output such as StagYY, the first and last saved radii can lie
inside the physical walls. Enter the known **native wall radius** as the
reference instead of `0`; do not mistake a cell-centre radius for the CMB or
surface. The boundary check uses sampled radii, so a small unresolved gap can
remain even when the physical walls match. No extrapolation fills that gap.
StagYY bundles record their native wall radii in
`metadata.json → source_grid.boundary_radii`; use the last value for the
mantle native surface reference.

To draw a composite cut, enable **Meridian 1** with a core field and
**Meridian 2** with a mantle field, and set both longitudes to the same value.
Keep both halves linked within each plane. The two annuli then meet at their
scaled boundary. Equator 1 and Equator 2 can be used similarly at `z = 0`.
Zoom out to include the mantle. Hide opaque spherical surfaces to expose the
interior, or use clipping and opacity. Decorative slice-gap fillers are disabled while a secondary dataset
is loaded, so they cannot cover real mantle data.

Depth controls (`r/ro`, Equator 2 `z/ro`) refer to the selected field's own
sampled outer radius. Camera distances remain in primary outer-radius units.
Planet images use **Image radius / outer** relative to the primary dataset;
for a core-primary Earth view, use about `6371/3480 = 1.83075` when the primary
outer sample is the CMB. Adjust for cell-centred boundaries if needed.

Radius settings are included in view codes. Dataset paths/identity are not:
load both intended datasets before restoring a composite view code.
The primary sequence controls playback and the time overlay; the secondary
stays on its loaded snapshot (the first frame if its root is a sequence).
Open a particular secondary frame folder to choose another snapshot.
Magnetic field lines also come from the primary dataset. There is no automatic
time synchronization, vector rotation between coordinate frames, or physical
coupling between simulations. Both inputs must use the same axis/longitude
convention for spatial comparisons.

## Portable view-state codes

The **View state** folder can copy, show, load, or save a compact `DTV2:` code.
A view state records the complete visual setup, including:

- selected fields and visibility switches;
- colour maps, custom colours, ranges, and opacities;
- slice positions, clipping, quarter masks, and isosurfaces;
- field-line style;
- Earth and lighting settings;
- camera position, target, scale, and field of view;
- background plus title/legend/quick-export visibility, collapse state,
  position, and size;
- export and video presentation settings.

It deliberately does **not** contain the primary or secondary dataset path,
secondary dataset identity, current sequence frame, or dataset-specific frame
ranges/cache state. Load a dataset first, then paste a view code to reproduce
the same figure setup without changing that dataset. Field names unavailable in
the current dataset are skipped and reported; all compatible settings are still
applied.

Older `DTV1:` codes remain readable, but any dataset path embedded in them is
ignored.

### Default view stored with a dataset

Put a plain UTF-8 file named **`view.DTV2`** beside `metadata.json`. Its contents
are the complete `DTV2:...` code produced by **View state → Copy code**, with
an optional final newline. No change to `metadata.json` is needed. DEEPscope
automatically applies that view when opening the primary dataset, before the
first render. The convention works with local folders, local-server paths,
HTTP datasets, Figshare and Zenodo records that include the file.

Opening a primary dataset, including **Load primary path** on the same dataset,
starts with the default camera, colours, visibility, scales, lines and panel
layout, then applies that dataset's saved view. Deleting the published view file
therefore restores the default appearance when the dataset is reopened. Partial
dataset view files also start from defaults, without inheriting the preceding
dataset's settings. To transfer your current setup deliberately, copy its view
code before opening another dataset and load that code afterwards.

To save the current setup, use **View state → Save view.DTV2**:

1. For a folder opened with **Select primary folder**, a supporting browser asks
   for write permission and creates or replaces `view.DTV2` in that folder.
   Reading a dataset never requests write access.
2. If the source is remote, was opened by a server path, or the browser only
   supports read-only folder selection, the viewer offers a `view.DTV2` file to
   save/download. Place it beside `metadata.json`, or upload it with the remote
   dataset. A web page cannot directly write into a Figshare/Zenodo record.

**Download view.DTV2** always offers a separate copy. After adding a file through
a download, reselect a folder opened with read-only file input so the viewer can
see the new file. After updating a remote record, publish the changes and reopen
the dataset. Each saved-view read refreshes the Figshare/Zenodo file list and
downloads the view without using cached contents, so a replaced file ID is
discovered without refreshing the page. Ordinary data reads still reuse their
caches. Keep the exact filename `view.DTV2`, including its capitalization.
On Figshare, saving an edit as a draft is not enough: the base DOI exposes the
latest **published** version ([Figshare versioning](https://info.figshare.com/user-guide/how-versioning-works/)).
Writing through a selected folder depends on the browser's
[File System Access permission support](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemHandle/requestPermission).

For a sequence, put the shared view at the root beside `sequence.json`; **Save
view.DTV2** writes there even when a later frame is selected. If the root has no
usable view file, the initial frame's `view.DTV2` is tried. The view is applied
once when opening the sequence, not at each playback frame. Secondary datasets
do not replace the primary view.

A missing view file uses the default appearance, reported as **default view
applied** in the title. Invalid/unreadable view files are reported without
blocking the dataset; optional network lookups have a five-second timeout. If
saved settings fail to render, the viewer retries the new dataset with its
default view. A failed dataset replacement restores the previous dataset and
view. Compatible saved settings are applied, unavailable
fields are skipped, and dataset paths/frame numbers embedded in a code are
ignored. Re-running a converter preserves a `view.DTV2` at the output root.

## Sequences

A sequence root has this shape:

```text
viewer_sequence/
├── sequence.json
└── frames/
    ├── state00001/
    │   ├── metadata.json
    │   └── ...
    └── state00002/
        ├── metadata.json
        └── ...
```

Playback controls select the first and last frame, frame rate, preload count,
and cache limit. Isosurfaces and field lines can be deferred during playback to
keep interaction responsive.

Changing frames preserves field selections, including independent meridian
halves, φ-calculator outputs, Mollweide maps and secondary-dataset fields.
Unavailable selections in hidden layers or unused calculator slots do not reset
the view. If a displayed field is missing from the requested frame, the viewer
keeps the preceding frame and reports the affected layer and field; select an
available field or hide that layer to continue. A failed load also retains field
choices made while the frame was loading. Colour maps and scale modes are kept;
automatic min/max limits still follow the values in each frame. Use manual
limits for a fixed numerical colour scale throughout a sequence.

Loading is transactional: metadata, coordinates, and a complete field are
validated before a new dataset replaces the current scene. Requests time out,
binary lengths must match the declared grid, a broken sequence frame stops
playback cleanly, and the viewer attempts to restore the last working dataset
or frame after a rendering failure.

Only the latest asynchronous request may replace a surface or field-line set.
A failed replacement leaves the preceding mesh displayed. Isosurface geometry
is cached independently of its colour, opacity, and transparency mode.

Sequence frames are checked against the primary sequence’s actual `r`, `theta`,
and `phi` arrays, not just their dimensions. Secondary datasets validate their
own coordinates and may use a different grid. If metadata declares a coordinates
file, that file is required. Uniform-grid fallback is only for legacy bundles
that do not declare one. A transferred view code validates field availability
(including the isosurface field) and restores numeric options such as the Earth
radius scale without loading a dataset or changing the selected frame.

## Export

### Mollweide map box

Open **Mollweide map → Show map and export** to display a global map alongside
the 3D view. Select any exported volume or stored surface field from the primary
or secondary dataset. Volume fields use **Volume radius r/ro**, with linear
interpolation between radial samples and periodic angular interpolation. Stored
surface fields use their own fixed surface, regardless of the radius slider.
Requests outside a volume field's native domain clamp to the nearest valid
radius, identified in the map title; padded solid regions are excluded.

The [Mollweide projection](https://proj.org/en/stable/operations/projections/moll.html)
uses north at the top and longitude increasing to the right. Controls include
central longitude, graticule, colour map, symmetric/automatic/manual colour
limits, panel location and width. Automatic limits use the selected radial slice;
manual limits provide a fixed scale across sequence frames. The title and colour
bar are included in the box. Position and size also carry into exports.

The map follows sequence playback and is included in PNG, PDF, PNG-sequence and
both video export modes when enabled. Settings are saved with the view. This
uses existing converted data; no reconversion is needed.

**Drag either the time box or the Mollweide box to move it.** Drag its bottom-right
corner handle to resize it proportionally. The map keeps its projection shape;
text scales without stretching. Their location menus offer a 3×3 arrangement:
top/middle/bottom combined with left/centre/right, plus **Dragged position**.
Dragging switches to that custom position. With a box focused, arrow keys move
it and Shift+arrow keys resize it. Position and size are saved in view codes and
stay proportional in PNG/PDF/video exports. Grab outlines and handles are not
exported; dragging is disabled while recording or exporting a sequence.

Enable the map and choose its field/depth/colours **before preloading a sequence**.
**Preload N frames**, **Preload selected range** and video preloading load the
map's source volume or stored surface and prepare its Mollweide image for each
frame. Playback reuses the prepared images, including after moving or resizing
the box. Changing field, depth, central longitude, graticule or colours creates
new images; preload again to prepare those settings for upcoming frames.
Map images share the sequence cache budget and its least-recently-used eviction;
evicted images are regenerated when needed. **Clear cache** clears them too.

### Image and video export

The export panel and **Export** folder provide:

- PNG with visible colour-bar legends;
- PDF with visible colour-bar legends;
- WebM camera rotation;
- an offline sequence of PNG frames, written to a selected folder or an
  uncompressed ZIP fallback.

PNG and PDF use the selected viewer background colour. Hidden or collapsed
legends are omitted, and visible legends follow their selected or dragged
position.

**Sequence playback → Simulation time box** controls a time label in the
viewport and in PNG, PDF, PNG sequences, and both video export modes. It is
enabled by default; choose its location, text size and significant digits there.
These settings are included in saved views. Time follows the current simulation
frame, independently of video FPS or playback speed.

All six converters already save the source simulation time as `time` in each
frame's `metadata.json`; sequence converters also include it in `sequence.json`.
Existing datasets with time metadata need no reconversion. Values retain the
simulation's native time units, labelled "native units" unless metadata supplies
`time_units`. Unknown time is displayed as `t = unknown`, never as zero or a
frame number. In particular, Rayleigh `Spherical_3D` headers do not contain
physical time: use `--time VALUE` for a single snapshot if known. Rayleigh
checkpoints carry time; `Spherical_3D` sequences without time data remain unknown.

Video motion modes include a fixed current view, 360° azimuth, combined
azimuth/elevation motion, and personalized staged motion. A custom specification
such as:

```text
-180p,45t;180p
```

rotates azimuth (`p`) and polar angle / colatitude (`t`) in degrees. Comma-separated commands
run together within a stage; semicolon-separated stages run in order.

## Common converted-data contract

A single-frame dataset normally contains:

```text
viewer_data/
├── metadata.json
├── coordinates.json          # optional for uniform grids
├── profiles.json             # optional
├── Br_volume.f32
├── Bt_volume.f32
├── Bp_volume.f32
├── T_volume.f32              # temperature or codensity
├── C_volume.f32              # composition, when present
└── ...
```

Volume arrays are raw little-endian float32 values in C-order
`(radius, theta, phi)`. Their exact element count must be:

```text
nr × ntheta × nphi
```

`metadata.json` maps display names to files:

```json
{
  "nr": 64,
  "ntheta": 128,
  "nphi": 256,
  "fields": {
    "Br": "Br_volume.f32",
    "T": "T_volume.f32",
    "C": "C_volume.f32"
  },
  "coordinates": "coordinates.json"
}
```

Surface fields, field-line files, radii, parameters, geometry, and provenance
are described by additional metadata keys written by the converters. Use an
existing converted dataset as the schema reference rather than editing binary
files by hand.

## Converter setup

Create an isolated Python environment:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
```

Install only the requirements needed for the selected converter:

```bash
python -m pip install -r requirements-converters.txt  # Leeds
python -m pip install -r requirements-xshells.txt     # XSHELLS
python -m pip install -r requirements-magic.txt       # MagIC bridge
python -m pip install -r requirements-calypso.txt     # Calypso (NumPy/SciPy)
python -m pip install -r requirements-quicc.txt       # QuICC/EPM (NumPy/SciPy/h5py)
python -m pip install -r requirements-rayleigh.txt    # Rayleigh (NumPy/SciPy)
```

Run any converter with `--help` for the complete and current option list.

### Angular spectral truncation

All six converters accept `--spectral-lmax L`. **The default is 0: keep all
available source degrees.** Omitting the option is equivalent to setting it to
0. This changes the Leeds converter's previous default of 128; specify 128
explicitly to retain that cutoff.

For example, add this to a Leeds, XSHELLS, MagIC, Calypso, QuICC or Rayleigh conversion command:

```bash
--spectral-lmax 128
```

When the input contains degrees above 128, this removes those modes while
**keeping the same reconstruction grid as a no-cutoff conversion**. Spectral
cutoff and grid reduction are independent in Leeds, XSHELLS, MagIC, Calypso,
QuICC and Rayleigh. There is no additional grid-mode option.

- `--spectral-lmax L` filters angular content only. Radial and angular sampling
  stay unchanged unless separate sampling options are supplied.
- `--downsample-theta N` and `--downsample-phi N` reduce the exported angular
  grid after reconstruction and diagnostics. Both default to 1 (no reduction).
- `--downsample-r N` separately reduces radial samples while keeping boundaries.

A float32 volume occupies `4 * nr * ntheta * nphi` bytes. **Cutoff alone no
longer makes these files smaller.** Using angular downsampling factors of 2
in both directions gives roughly one quarter of the volume size (exact counts
include retained endpoints). Downsampling is filtered and can change the
remaining field; compare resolutions before choosing factors for a figure.

For a controlled comparison of a low-degree mean flow with the unfiltered
result, use the same input, radial settings, fields and colour limits, and add:

```bash
--spectral-lmax 40 --downsample-theta 1 --downsample-phi 1
```

To additionally request smaller exported files, change the angular downsampling
factors, for example to `--downsample-theta 2 --downsample-phi 2`.
`metadata.json` records the cutoff, synthesis grid and final output grid under
`spectral_truncation`, with sampling factors under `sampling`.

Leeds and XSHELLS zero rejected native scalar and poloidal/toroidal coefficients
without shrinking their transform layouts. Calypso, QuICC and Rayleigh
checkpoints omit higher-degree terms while evaluating on the unchanged grid.
For spectral inputs, “original grid” means the converter's no-cutoff
reconstruction grid; it need not be a spatial grid stored in the restart.
XSHELLS `--nlat`/`--nphi` remain explicit reconstruction-grid overrides.

MagIC graphic files and Rayleigh Spherical_3D files contain physical samples.
The converter projects the native data onto scalar/vector spherical harmonics,
then synthesizes the retained degrees at the original angular sample positions.
Scalars keep their degree-zero mean; velocity and magnetic fields use the
coupled components of the [Q/S/T formulation](https://nschaeff.bitbucket.io/shtns/vsh.html).
Native Gauss colatitudes are required for this projection.

Gradients, EMF, induction and field lines are calculated from the filtered
source fields before output downsampling. Nonlinear products can contain higher
degrees than the input cutoff; preserving the grid is not a general guarantee
of nonlinear de-aliasing. Check convergence for the quantities you use.
CMB/Earth map cutoffs and MagIC/Calypso/QuICC/Rayleigh's `--external-lmax`
(default 32) remain separate controls. ASPECT and StagYY have no
`--spectral-lmax` option; their existing resampling controls are unchanged.

## Leeds converter

Convert one state file:

```bash
python tools/convert_leeds_to_viewer.py \
  --state /path/to/state00001.cdf.dat \
  --out public/data_leeds
```

Convert a numbered sequence:

```bash
python tools/convert_leeds_to_viewer.py \
  --folder /path/to/leeds_run \
  --sequence-first 1000 \
  --sequence-last 2000 \
  --sequence-step 50 \
  --sequence-clear \
  --out public/data_leeds_sequence
```

The bundled `modules.py` contains the Leeds shell and regular full-sphere
spectral transforms. Geometry can be detected or set explicitly. Optional
outputs include spherical and cylindrical scalar gradients, azimuthal means and fluctuations, magnetic
field continuation, internal/exterior field lines, motional EMF, and induction.

Converter version 3.3 corrects the Leeds longitude coordinates to match SHTns:
`phi[j] = 2*pi*j/nphi`, with no duplicate endpoint. Regenerate older Leeds
bundles to apply this correction; updating the viewer alone cannot repair
coordinates and field-line geometry already exported into a bundle.

### Dimensionless parameters (all converters)

The Leeds command is now `python tools/convert_leeds_to_viewer.py` (npm:
`npm run convert-leeds -- ...`). Update scripts using the old filename.

Parameters come from native simulation metadata, **never folder or file names**.
Explicit `--Ek`/`--E`, `--Pr`, `--Sc`, `--RaT`/`--Ra`, `--RaC`/`--Ra_comp`,
and `--Pm` overrides take precedence. Missing Ek, Pr, Sc, RaT, RaC and Pm are
requested individually when running interactively. Blank answers leave values
unknown (`null` in metadata); prompts appear on separate lines. Use
`--no-parameter-prompt` for batch jobs; missing values are reported.

An explicit `--RaC 0` selects a thermal-only conversion. All six converters
skip composition synthesis where their input format permits it and omit `C`,
`C_nom0`, `C_phiavg`, every composition gradient, and composition profiles.
`N2` retains its thermal contribution. This policy applies only to the explicit
CLI option; a zero stored in native metadata does not silently discard a field.
Combining `--RaC 0` with a composition name in `--output` is an error. With
`--incremental`, the new staged bundle also removes previously managed
composition `.f32` files while preserving `view.DTV2`.

Leeds reads NetCDF global attributes: `E → Ek`, `Ra → RaT`, `Ra_comp → RaC`,
and `Pr`, `Sc`, `Pm` directly. Optional `Ro`, `q` and `riro` (saved as
`radius_ratio`) are retained when present, without prompting for these
code-specific extras. Both NetCDF4 and older NetCDF3 files are supported.
MagIC reads its graphic/header and associated log metadata; QuICC reads its
HDF5 physical parameters; Calypso reads its native dimensionless controls;
Rayleigh reads `main_input`. XSHELLS uses exposed native field-header parameters;
standard field files may lack them, in which case supply overrides or answer
the prompts. No directory-name values are substituted.

Native N2 conventions remain source-specific. Calypso's native momentum
coefficients remain authoritative unless explicitly overridden; a modified
Rayleigh number is not silently treated as conventional Ra. Leeds omits N2
when its required inputs remain unknown, while exporting the other fields.

Each sequence frame reads its own native parameters. Answers to missing-value
prompts are reused only where later frames also lack that value. Explicit CLI
overrides apply to every frame. Existing numerical caches remain usable through
the Leeds rename; metadata/output validation is refreshed on the first update.
Unchanged incremental conversions still skip; use an explicit parameter override
when changing a previously entered value.

## XSHELLS converter

Discover conventional files from a run folder and tag:

```bash
python tools/convert_xshells_to_viewer.py \
  --folder /path/to/xshells_run \
  --tag run_tag \
  --out public/data_xshells
```

Or provide explicit files:

```bash
python tools/convert_xshells_to_viewer.py \
  --velocity /path/to/fieldU.run_tag \
  --magnetic /path/to/fieldB.run_tag \
  --temperature /path/to/fieldT.run_tag \
  --composition /path/to/fieldC.run_tag \
  --out public/data_xshells
```

The converter supports shell and conducting-inner-core geometry, selectable
SHTns output grids, downsampling, gradients, `N2`, magnetic continuation,
field lines, EMF, and induction when the source quantities are available.
Direct script invocation resolves the bundled `modules.py` automatically;
XSHELLS does not need the Leeds-only `--modules-dir` option.

## MagIC converter

The MagIC converter reads genuine 3-D graphic snapshots through the official
`MagicGraph` class, with a DEEPscope compatibility reader for complete Version 9
fluid shells whose declared inner-core records are absent. The MagIC Python
installation needs no modifications. Make the package importable, for example:

```bash
git clone https://github.com/magic-sph/magic.git ../magic
python -c 'import sys; sys.path.insert(0, "../magic/python"); from magic import MagicGraph; print("MagicGraph OK")'
```

Convert one snapshot:

```bash
python tools/convert_magic_to_viewer.py \
  --graph /path/to/G_17.run_tag \
  --magic-python-dir ../magic/python \
  --out public/data_magic
```

Archived names such as `G_a60.run_tag` work directly with `--graph`; no rename
or symbolic link is required. The `a60` token is kept as a file identifier and
does not imply time averaging. Numeric folder/sequence selection continues to
select `G_<number>` files only.

Some Version 9 archives declare an inner radial grid but end immediately after
the complete fluid shell. DEEPscope validates the exact shell size, record
markers and grid coverage, then reads the seven available fields (entropy,
three velocity and three magnetic components). It warns about the absent IC
records and records this in `metadata.json` under `source_reader` and
`inner_core.available=false`. The header's conductivity ratio `sigma` and
conducting-boundary classification are preserved. There are no invented
inner-core samples. Omission during export cannot be distinguished from a
download truncated exactly at the shell boundary; compare the archive checksum
if available. Partial shell/IC records are not silently accepted by this path.
Normal files, including those with IC records, still use `MagicGraph`.
Input precision must match the file (`--precision float64` for double precision).

Convert a sequence:

```bash
python tools/convert_magic_to_viewer.py \
  --folder /path/to/magic_run \
  --tag run_tag \
  --sequence-first 1 \
  --sequence-last 20 \
  --sequence-step 1 \
  --sequence-clear \
  --magic-python-dir ../magic/python \
  --out public/data_magic_sequence
```

Depending on the source file, the converter can write velocity, magnetic,
entropy/temperature, composition, pressure, phase, mean/fluctuating fields,
gradients, `N2`, EMF, induction, CMB/Earth magnetic maps, and field lines. It
unfolds MagIC `minc` symmetry and converts arrays to increasing-radius
`(radius, theta, phi)` order.

An open validation source is Yifan Wu's MagIC dataset on
[Zenodo record 8036223](https://zenodo.org/records/8036223). See
[`MAGIC_CONVERTER.md`](MAGIC_CONVERTER.md) for the tested archive member,
extraction command, physical parameters, and detailed caveats.

## Calypso converter

The Calypso converter reads merged ASCII/binary spectral restarts with their original
`control_MHD` and linked spherical-grid controls. No Calypso installation or
SHTns is required. Keep the extracted archive's directory structure intact.

```bash
python3 tools/convert_calypso_to_viewer.py \
  --folder /path/to/shell/dynamobench_case_1 \
  --out public/data_calypso \
  --incremental --emf --induction \
  --cmb-br-ltrunc 13 --field-line-mode both \
  --line-seeds 360 --external-rmax 40 --external-nr 192 \
  --line-max-steps 4000
```

The latest restart is selected; `--state-number 0` selects the initial state.
All source degrees are retained by default. For the supplied L=63 benchmark,
`--spectral-lmax 32` removes higher degrees while retaining the 96 × 192
angular grid. Use explicit angular downsampling to reduce output size.
Add `--sequence-first 0 --sequence-last 1 --sequence-step 1` to convert both
supplied restarts. Temperature/codensity is `T`; composition, when present, is `C`.

Full-sphere `half_Chebyshev` grids and native `merged_bin_gz` restarts are
supported, including the separately stored centre node. For the supplied
full-sphere run, use `--folder /path/to/full_sphere/sph_shell_842`; the same
export options apply. Restart file indices and solver timestep numbers are
stored separately: `rst.99.fsb.gz` contains simulation step 990000.
The shell run is checked against its analytic initial field and independent
physical snapshot; the real full-sphere restart is checked for binary layout,
grid/centre consistency and a complete export. Analytic fixtures check the
full-sphere vector reconstruction.
See [CALYPSO_CONVERTER.md](CALYPSO_CONVERTER.md) for native format requirements,
N2 normalization, equations and supported control layouts.

## QuICC / EPMDynamoCode converter

```bash
python3 tools/convert_quicc_to_viewer.py \
  --state /path/to/state0000.hdf5 \
  --out public/data_quicc \
  --incremental --cache-dir "$HOME/.cache/deepscope" \
  --emf --induction --cmb-br-ltrunc 13 \
  --field-line-mode both --line-seeds 360 \
  --external-rmax 40 --external-nr 192 --line-max-steps 4000
```

Use `--folder` to select the latest numbered state, `--state-number` for a
specific index, or `--sequence-first/--sequence-last/--sequence-step` for a
sequence. Default spectral truncation is off; `--spectral-lmax 128` filters
coefficients before reconstruction. Incremental conversion reuses each native
field synthesis when you add diagnostics or change field-line settings.

This reader supports legacy EPM and modern QuICC **full-sphere Worland** states
(`WLFl`/`WLFm`), with analytic regular limits at the centre, and **spherical-shell
Chebyshev** states (`SLFl`/`SLFm`). Shell boundaries come from native
`physical/lower1d` and `physical/upper1d` values. The same command selects the
correct radial reconstruction automatically. Extract archives first and pass
the `.hdf5` state to `--state`. Cartesian/cylindrical schemes and separate
imposed/background files need their own readers; these formats provide no
separately resolved inner-core fields for `--inner-core-only`. Source scalar coefficients are exported
as stored, without adding an assumed conductive background.

Standard builds are detected by file layout: EPM uses its Schmidt normalization;
modern QuICC uses SHUnity. Custom solver builds must select the matching
`--angular-normalization`, `--worland-family` and `--worland-normalization`.
N² requires an explicit `--n2-convention` because the state format does not
identify the model’s Rayleigh normalization; gradients are exported by default.
See [QUICC_CONVERTER.md](QUICC_CONVERTER.md) for equations, normalization limits,
a verified downloadable dynamo benchmark and the validation command.

## Rayleigh converter

Rayleigh full `Spherical_3D` snapshots and supported version-2, single-domain
Chebyshev checkpoints can be converted without installing Rayleigh:

```bash
python3 tools/convert_rayleigh_to_viewer.py \
  --checkpoint /path/to/run/Checkpoints/00040000 \
  --out public/data_rayleigh \
  --incremental --cache-dir "$HOME/.cache/deepscope"
```

For physical outputs, use `--snapshot /path/to/Spherical_3D/00040000_grid`.
The shared diagnostics and magnetic field-line options apply when the source
contains the required fields. N2 is omitted unless a matching convention is
explicitly selected. See [RAYLEIGH_CONVERTER.md](RAYLEIGH_CONVERTER.md) for
supported layouts, equations, sequences and a tested public convection dataset.

## Vorticity and magnetic polarity

All six converters export `vort_r`, `vort_theta`, `vort_phi`, `vort_s`, `vort_z`
and `vort_abs` when velocity is available. These are components and magnitude
of **curl(u)** in the input velocity's reference frame; no planetary `2 Omega`
term is added. They can be selected for slices and isosurfaces.

For yellow/blue magnetic lines or B² tubes, choose **Colour by → Local radial
polarity**: yellow for local outward `Br > 0`, blue for inward `Br < 0`.
Colour can change along a line. **CMB starting polarity** retains the older
single-colour footpoint convention. Grey local-polarity samples have zero or
unavailable Br; older bundles need reconversion to supply local values.

Rerun the same converter command with `--incremental` and its existing cache
to add these outputs. Cached compatible line paths are sampled, not retraced.
See [VORTICITY_POLARITY.md](VORTICITY_POLARITY.md) for equations, units, centre
handling, update instructions and validation.

## Useful converter options

The six converters intentionally share common controls where possible:

```text
--spectral-lmax L
--output ur Br C vort_r
--downsample-r N --downsample-theta N --downsample-phi N
--geometry auto|full-sphere|shell|conducting-inner-core
--skip-field-lines
--field-line-mode shell|exterior|both
--line-seeds N
--cmb-br-ltrunc L
--earth-br-ltrunc L
--emf
--induction
--incremental
--cache-dir /path/to/conversion-cache
--force
--Ek VALUE --Pr VALUE --Sc VALUE --RaT VALUE --RaC VALUE
```

Not every option applies to every source format. A converter writes only fields
supported by its input and does not invent absent magnetic or compositional
quantities.

### Selecting specific volume fields

All six converters accept `--output` followed by case-sensitive field names:

```bash
python3 tools/convert_leeds_to_viewer.py \
  --state /path/to/state00001.cdf.dat \
  --out public/data_selected \
  --incremental \
  --output ur Br T vort_r
```

This writes only `ur_volume.f32`, `Br_volume.f32`, `T_volume.f32` and
`vort_r_volume.f32`, together with the metadata and coordinates needed by the
viewer. Other volume diagnostics, surface maps and field lines are skipped,
even if map or field-line options appear in the command. Native input readers
may still read a whole snapshot; vector transforms and curls calculate coupled
components when required. Those dependencies remain internal and are not
exported. For example, `vort_r` needs the velocity vector but does not request
helicity, scalar gradients or magnetic diagnostics.

**Omit `--output` to retain the normal full export.** The existing `--emf` and
`--induction` switches remain opt-in. With explicit selection they enable the
calculation but export only the named components, for example:

```text
--output ur Br EMFr --emf
--output vort_r vort_z Ir Iz --induction
--output grad_sT grad_zT grad_sC_nom0 grad_zC_nom0
```

Here `s = r sin(theta)` is cylindrical radius. Across every converter, `T`
means temperature or codensity and `C` means composition. An unsuffixed field
contains the complete scalar, including `m=0`; `_nom0` means that the
axisymmetric component has been removed. Thus `grad_sT` is the full thermal
gradient and `grad_sT_nom0` is its non-axisymmetric part. They are projections
of the physical spherical gradient:

```text
grad_s f = sin(theta) grad_r f + cos(theta) grad_theta f
grad_z f = cos(theta) grad_r f - sin(theta) grad_theta f
```

The implementation differentiates the full scalar and then removes its
azimuthal mean for `_nom0`. Because differentiation and the cylindrical basis
projection are linear and their coefficients do not depend on longitude, this
is mathematically equivalent to removing `m=0` before taking the gradient (up
to floating-point roundoff). A regression test checks both routes directly.

### Mean derivatives and scalar advection

All six converters (Leeds, XSHELLS, MagIC, Rayleigh, QuICC/EPM and Calypso)
include these additional fields in a normal export when their source fields
are available:

| Field | Definition |
| --- | --- |
| `dthetaT_phiavg` | ∂⟨T⟩φ/∂θ |
| `dthetaC_phiavg` | ∂⟨C⟩φ/∂θ |
| `dzup_phiavg` | ∂⟨uφ⟩φ/∂z at fixed cylindrical radius s |
| `advT` | u · ∇T |
| `advC` | u · ∇C |

Here θ is **colatitude in radians**, so the first two fields have no `1/r`
factor. Longitude is the only averaged direction; the three mean derivatives
are repeated along longitude in the volume. With `s = r sin(θ)` and
`z = r cos(θ)`, the axial derivative is
`cos(θ) ∂r⟨uφ⟩φ − sin(θ)/r ∂θ⟨uφ⟩φ`.
Advection uses the **positive** sign and the complete instantaneous fields:
`ur ∂r f + uθ/r ∂θ f + uφ/(r sin(θ)) ∂φ f`.
It is not the advection of the longitude-averaged scalar.

Calculations use native physical grids before viewer downsampling, in native
code units. `T` is the exported thermal scalar (temperature, entropy or
codensity, depending on the source); `C` is composition. No additional
background profile is added. Advection is restricted to the common scalar and
velocity radial domain. Derivatives do not cross zero-padded solid regions.
At a full-sphere centre, the mean derivatives vanish; advection uses a finite
Cartesian gradient estimated from the scalar's radial derivative. Definitions
and conventions are also recorded in `metadata.json` under `scalar_diagnostics`.

Rerun the existing conversion command, optionally with `--incremental`, to add
these fields to an existing dataset. To export **only** these five fields:

```text
--output dthetaT_phiavg dthetaC_phiavg dzup_phiavg advT advC
```

Leave out the two composition fields when no composition is available;
`--RaC 0` disables them. `--no-gradients` suppresses all five fields.
Where supported, `--no-m0-fields` suppresses the three mean derivatives while
retaining advection. Explicit selections that conflict with these flags fail
with an error. The new volumes are available in the viewer's variable lists.

### Selection dependencies and incremental updates

Induction calculates its required EMF internally; you need not export EMF or
add `--emf` just to select induction. Field availability depends on the input;
unknown names, unavailable fields, missing required N2 parameters/conventions,
and conflicting options produce an error without replacing a valid existing
bundle. Mean/fluctuation selections conflict with `--no-m0-fields`; gradient
and N2 selections conflict with `--no-gradients`. `--inner-core-only` is a
separate update mode and cannot be combined with `--output`. Selected magnetic
fields still include available conducting inner-core data.

Use the same `--output` list with sequence conversion to select every frame.
With `--incremental`, extending/changing the list reuses compatible cached
calculations and publishes exactly the new selection. Fields removed from the
list are removed from the new bundle. Removing `--output` restores the normal
export on the next conversion.

### Incremental conversion

All six converters accept **`--incremental`**. Add it to the same conversion
command, keeping its source and output paths:

```text
--incremental
```

The first incremental run calculates the requested bundle and saves a
lossless cache of selected expensive operations, including native transforms,
gradients, magnetic diagnostics, surface synthesis and field-line tracing.
Later runs check source contents, options, calculation code, backend versions,
and cached-file checksums before reusing results. An unchanged complete bundle
is skipped. Changed conversions reuse matching calculations and publish a
new validated bundle; simple arithmetic, output assembly and file I/O can
still run. Adding a diagnostic does not require repeating cached transforms.

Existing bundles without a calculation cache need an initial conversion to
populate it, except for the dedicated inner-core-only update below. Native precision and working grids are retained: downsampled
viewer `.f32` files are not used to reconstruct missing native calculations.
Changing inputs, truncation, grids, or the relevant calculation invalidates
affected results. A damaged cache entry is recomputed. Source and output checks
still read files, so checking a large bundle takes time even when no calculation
is needed.

By default the cache is `.deepscope-cache/` at the Git project root (or beside
the output when outside a checkout), outside the published `public/` tree.
The cache requires additional disk space and is ignored by Git. Use
`--cache-dir /path/to/conversion-cache` to place it elsewhere, outside the
output and `public/`. Deleting this disposable cache leaves converted data
intact; missing calculations will be rebuilt when needed.

Combine **`--incremental --force`** to recompute and refresh cached calculations.
Without `--incremental`, conversion runs normally. Leeds, MagIC, Calypso, QuICC and Rayleigh sequence
extensions reuse unchanged frames and preserve root and per-frame `view.DTV2`
files. XSHELLS keeps its existing single-snapshot interface. Previous output
backups and validation before publication also apply to incremental runs.

### Field-line runtime and progress

All six converters use the shared serial CPU tracer. They now report the
internal, exterior and return-branch stages, completed seed counts, current
integration step and elapsed time approximately every five seconds. Writing
large line files, saving completed line calculations and final validation
are also announced.
Line JSON is encoded in memory before writing, so peak memory includes the
largest encoded line file.

`--line-seeds 360` selects a 13 × 28 grid (364 seeds). Internal lines are traced
in both directions; `--line-max-steps 4000` is a limit per branch, not a total
for the dataset. Lines that wind inside the fluid can use the full budget.
The seed counter can therefore advance unevenly. Exterior lines and return
branches run afterwards. `--external-rmax` controls the exterior domain and
does not explain time spent tracing inside the shell.

A prepared interpolator reuses the fixed longitude spacing and one set of
cell weights for all three magnetic components. It preserves the existing
trilinear interpolation, RK4 steps, boundary rules and sampled strengths.

With `--incremental`, calculations already saved to cache survive Ctrl+C.
An interrupted field-line stage is not checkpointed per seed: that stage starts
again, while cached native fields and diagnostics are reused. Keep the cache
and rerun the same command. Publication occurs only after bundle validation,
so interruption leaves the preceding published dataset intact.

For a quick volume-only preview, append `--skip-field-lines`. Remove that flag
on a later incremental run to add field lines without repeating matching
cached transforms. An existing complete output with lines will be replaced
by the requested volume-only bundle if this preview flag is used.

### Magnetic fields inside the inner core

The same `Br`, `Bt`, `Bp`, `Babs`, magnetic azimuthal means and fluctuations
can cover both the fluid outer core and the solid inner core. Only stored
magnetic data are used:

- **Leeds:** separate `icr`, `icBP` and `icBT` arrays in classic NetCDF or HDF5
  states are detected automatically. Padded IC arrays are read using the length
  of `icr`. Older unmarked potentials are conventional coefficients; marked
  `regular_r_power_g_x` potentials use their saved radial power offsets.
- **XSHELLS:** the native `fieldB` radial domain must extend below the fluid ICB.
- **MagIC:** the graphic file must contain `radius_ic`, `Br_ic`, `Btheta_ic` and
  `Bphi_ic`. Incomplete core vectors or radii outside the ICB are rejected.
- **Calypso:** native spectral magnetic data must extend below the fluid ICB,
  with matching radial and boundary controls.

A Leeds checkpoint may omit the native compositional scalar `Comp`. The converter
then exports the available velocity, magnetic and thermal fields without calling
SHTns on missing coefficients or inventing zero composition. This is recorded in
`metadata.json` under `composition`; an explicit `--output` request for composition
or one of its derivatives fails with a clear missing-field message. If `RaC` is
nonzero or unknown, `N2` is omitted because its composition contribution cannot
be evaluated (`--output N2` is rejected). If the simulation is thermal-only,
supply its actual value `--RaC 0` to retain thermal `N2`. Entering a Rayleigh number
does not create a missing field. Native Leeds `C` is exported as temperature `T`;
native `Comp` is exported as composition `C`.

If a Leeds checkpoint declares separate `icBP`/`icBT` arrays but their sampled
values are nonfinite or unwritten NetCDF fill values, conversion stops. This
may be an unused optional record or a damaged checkpoint; it is not evidence
of zero magnetic field. To export only the main grid, explicitly add
`--skip-inner-core-data`. It bypasses the separate `icr/icBP/icBT` records,
preserves the main-grid geometry and coefficients, and records the omission as
`separate_inner_core_data.skipped_by_user=true` in `metadata.json`. Data already
inside a combined main grid remain available. The option is forwarded to sequence
frames, participates in incremental-cache validation, and conflicts with
`--inner-core-only`. **Do not use `--no-inner-core` as a substitute:** that option
selects full-sphere geometry. The original checkpoint is never modified.

In the viewer, choose **Magnetic volume region → Inner core only** to restrict
magnetic radial spheres, equatorial/meridional slices and isosurfaces to that
region. **Whole core** displays both domains; **Fluid outer core** excludes the
solid interior. Choose a magnetic field on the desired slice and hide the
**ICB surface** (and CMB surface if necessary) to expose the interior. The
region choice is saved in DTV2. On datasets without resolved inner-core data,
it falls back to the available radial domain.

Fluid-only scalar, velocity and derived fields remain restricted to their
native domain. Their zero padding is excluded from slices and isosurface
interpolation. This avoids artificial isosurfaces at the solid/fluid boundary.
The output keeps one shared radial grid, without duplicate ICB coordinates;
the shared ICB sample comes from the existing outer-core output. Field lines
remain the existing fluid-shell/exterior traces. No unmeasured central region
is extrapolated: an `icr` grid starting above zero retains that smallest radius.

#### Add the core to an existing conversion

Append this option to the **same source/output command**:

```text
--inner-core-only
```

It works with or without `--incremental` and needs no calculation cache. It
requires the existing `conversion_manifest.json` to match the simulation
inputs, and verifies the existing converted files before making changes.
For example, from the repository root:

```bash
python tools/convert_leeds_to_viewer.py \
  --state simulation/state00001.cdf.dat \
  --modules-dir . \
  --out public/my_data \
  --inner-core-only
```

Use your existing paths in this example. Keep the existing sequence range for
a Leeds or MagIC sequence; each saved frame is checked and updated, including
the first-frame copy at the sequence root. XSHELLS retains its single-snapshot
interface.

This mode **uses the existing bundle's angular truncation and sampling**.
Other calculation options are not applied; `--force` is incompatible. Leeds
synthesizes only the separate inner-core magnetic data and prepends their
samples. Existing outer-core `.f32` samples are copied byte for byte; profiles,
surface fields, field-line files and saved views are retained. Binaries become
larger because the common grid gains radial rows. Reading checksums, copying
files and retaining the preceding output backup still require time and disk
space. A repeated core update does not synthesize the core again.

XSHELLS and MagIC normally already export the available inner-core data. Their
core-only update adds the explicit domain metadata to an older bundle without
running native transforms or diagnostics. If an old bundle has no core data
and the format requires reconversion, the update reports that instead of
inventing an internal field; use a normal `--incremental` conversion with the
native magnetic input. Changed simulation files or incomplete outputs require
a normal conversion as well.

The Leeds conventional reconstruction uses direct SHTns coefficients
`Q = l(l+1) P/r`, `S = P/r + dP/dr`, `T = T`, with a local physical-radius
polynomial derivative (KL=3). Marked regular potentials use the nonsingular
powers in `r` and derivatives in `x=r²`. The native layout and derivative
convention can be checked in the Leeds
[state writer](https://github.com/Leeds-Spherical-Dynamo/leeds-code/blob/main/program/io.F90),
[radial operators](https://github.com/Leeds-Spherical-Dynamo/leeds-code/blob/main/modules/meshs.F90)
and [magnetic QST conversion](https://github.com/Leeds-Spherical-Dynamo/leeds-code/blob/main/modules/variables.F90).

### Isosurface legends

When an isosurface has visible geometry, the movable legend panel shows its
colour swatch, field name and threshold (for example, `ur = 0.1` and
`ur = -0.1`). Only enabled, displayed surfaces appear. Colour edits update the
swatches; a pending or failed rebuild keeps the values of the preceding mesh.
PNG/PDF exports include the same swatches and values when legends are visible
and expanded. Collapsing or hiding the legend follows the existing export
behaviour.

### Sampling and output safety

Radial downsampling retains both radial endpoints and the CMB/ICB. Angular
downsampling applies a Gaussian low-pass in physical colatitude and Fourier
resampling in longitude. Longitudes remain uniformly spaced around the full
period even when the requested stride does not divide the native sample count.
Surface maps use the same angular sampling as volumes. These filters reduce
aliasing; they are not a replacement for checking resolution convergence.
Diagnostics and field lines use the working grid before these output strides
are applied. That grid is unchanged by `--spectral-lmax`; the cutoff only changes
the retained harmonics. Leave the strides at 1 when no further viewer-grid filtering is
wanted.

Scalar naming version 2 uses one unambiguous contract: temperature/codensity
is `T`, composition is `C`, unsuffixed diagnostics retain `m=0`, and `_nom0`
removes it. Consequently the full buoyancy diagnostic is `N2` and its
non-axisymmetric part is `N2_nom0`. The viewer migrates old saved-view field
choices when they are applied to a version-2 bundle. Rerunning a normal
conversion with `--incremental` publishes canonical `.f32` filenames and
removes obsolete managed volume files while preserving `view.DTV2`.

All three converter CLIs build into a staging directory and validate the
complete bundle before replacing `--out`. A failed conversion or sequence frame
leaves the previous output intact. The old output is retained at the printed
backup path: `.deepscope-backups/` at the Git checkout root when on the same
filesystem, otherwise a sibling `.deepscope-backup-*` directory. Backups consume
disk space; keep them out of published datasets and remove them manually only
after checking the new output. Unrelated files in the output are preserved.
Use a dedicated output subdirectory, not the current directory or repository
root. `--sequence-clear` remains accepted for compatibility; a new sequence is
always staged in full and published only after every selected frame succeeds.

NaN, infinity, and float32 overflow now stop conversion instead of becoming
zeros or invalid binary values. The explicitly reported XSHELLS singular
`r=0` spherical-component regularization is retained. A failed second publish
rename is rolled back; an abrupt process interruption between the two renames
may require restoring the printed backup manually.

## Validation

Run the converter test suite:

```bash
npm run test-converters
```

Run viewer logic regressions, then validate syntax and the production bundle:

```bash
node --test tests/test_viewer_regressions.mjs
node --check src/main.js
npm run build
```

The viewer regressions use test doubles for rendering and networking. They do
not replace a browser/GPU check of the demo, remote loading, and exports.

Additional scientific and release checks are documented in:

- [`CONVERTER_VALIDATION.md`](CONVERTER_VALIDATION.md);
- [`BUILD_VALIDATION.md`](BUILD_VALIDATION.md);
- [`LEEDS_XSHELLS_OUTPUT_PARITY_NOTES.md`](LEEDS_XSHELLS_OUTPUT_PARITY_NOTES.md);
- [`MAGIC_CONVERTER.md`](MAGIC_CONVERTER.md).

## GitHub Pages deployment

The workflow in `.github/workflows/deploy-pages.yml` installs dependencies,
builds `dist/`, and deploys it to GitHub Pages.

Repository setup:

1. Open **Settings → Pages**.
2. Under **Build and deployment**, select **GitHub Actions**.
3. Push to `main`, or run the workflow manually from **Actions**.
4. Open the URL reported by the deploy job.

For a public repository whose code should remain owner-controlled, enable a
`main` branch ruleset under **Settings → Rules → Rulesets**. Require pull
requests, prevent force pushes and deletion, require successful Actions checks,
and restrict updates to the repository owner or an approved team. Public users
can read or fork the code, but cannot push to the repository unless explicitly
granted write access.

See [`GITHUB_PAGES.md`](GITHUB_PAGES.md) for the deployment and privacy model.

## Troubleshooting

### A remote dataset does not load

- Confirm the record is public.
- Confirm `metadata.json` or `sequence.json` is present as an individual file.
- Confirm every file name in the metadata matches exactly, including case.
- Confirm each `.f32` size is `nr × ntheta × nphi × 4` bytes.
- For a generic web host, inspect its CORS response headers.
- Do not paste an ordinary cloud-drive folder sharing page.

The viewer reports timeouts, missing files, invalid JSON, coordinate-size
mismatches, and truncated arrays rather than silently continuing.

### The viewer becomes slow on a sequence

- Reduce the preload frame count.
- Lower the cache limit.
- Enable deferred isosurfaces and field lines.
- Downsample during conversion.
- Pause playback before changing expensive isosurface or field-line options.

### The site still shows an older build

Check the latest GitHub Actions run, then perform a hard refresh. GitHub Pages
may take a short time to publish after the workflow completes.

### MagIC cannot import `MagicGraph`

Pass the directory containing MagIC's `magic` Python package:

```bash
python tools/convert_magic_to_viewer.py \
  --graph /path/to/G_1.run_tag \
  --magic-python-dir /path/to/magic/python \
  --out public/data_magic
```

## Project layout

```text
DEEP/
├── .github/workflows/deploy-pages.yml
├── cloudflare/figshare-proxy.js
├── index.html
├── src/
│   ├── main.js
│   └── style.css
├── public/
│   ├── assets/
│   └── data/
├── tools/
│   ├── convert_leeds_to_viewer.py
│   ├── convert_xshells_to_viewer.py
│   ├── convert_magic_to_viewer.py
│   └── make_demo_data.py
├── tests/test_converter_package.py
├── modules.py
├── package.json
└── package-lock.json
```

## License

See [`LICENSE`](LICENSE).

Field-line polarity colours are customizable under **Magnetic field lines**:
**Br > 0 colour** and **Br < 0 colour**. Choose **Local Br (along line)** for
local outward/inward direction, or **Starting CMB Br (whole line)** to identify
the starting footpoint. Both colours are saved in DTV2 and included in legends
and exports. See [polarity conventions](VORTICITY_POLARITY.md#comparing-line-colours-with-the-cmb)
when comparing lines with a truncated CMB map.


### ASPECT mantle convection

Convert complete 3-D spherical-shell ASPECT `.vtu`/`.pvtu` output or a
`solution.pvd` sequence using `tools/convert_aspect_to_viewer.py`. It retains
physical radii, stores simulation time when available, and exports temperature,
spherical velocity, available scalar fields and scalar-transport diagnostics.
Mantle boundaries are labelled Surface/CMB in the viewer.

See [ASPECT_CONVERTER.md](ASPECT_CONVERTER.md) for installation, a small tested
3-D plume initial-condition example, the published ASPECT/CitcomS convection
dataset, download/extraction commands, sequences and numerical limitations.

### StagYY 3-D mantle convection

Convert legacy binary **Yin–Yang mantle volumes** using
`tools/convert_stagyy_to_viewer.py`. Both spherical patches are included, with
temperature, viscosity, pressure, velocity, anomalies, longitude averages,
mean derivatives and advection. Native radii and saved simulation times are
preserved. Multiple snapshots produce a viewer sequence.

See [STAGYY_CONVERTER.md](STAGYY_CONVERTER.md) for the verified CC0 Langemeyer
et al. (2021) **3-D initial-condition snapshot**, the checksum-verifying
downloader, installation, conversion commands and supported formats. This
example contains mantle interior fields; it is not a surface-only dataset.
The guide also includes the Mallard et al. (2016) PJB6_YS1 model with ten
3-D snapshots. Converter version 1.1 excludes redundant Yin–Yang corners
before interpolation, fixing meridional bands in older StagYY conversions.
Reconvert existing StagYY datasets with `--force` after updating.

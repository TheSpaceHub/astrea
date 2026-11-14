# Whole-Moon horizons at 1 km on an NVIDIA GPU (Windows)

`steps/13_global_horizons.py` computes the skyline of every point on the Moon: 11520 x 5760
cells (32 per degree, about 0.95 km), 360 directions each, out to 150 km, with the Moon's
curvature. Mission-window checks (Sun and Earth visible during a given period) then only need
these skylines plus the Sun/Earth positions, with no ray marching.

Input: one global height map, `pipeline/out/terrain/moon_terrain_32ppd.tif` (188 MB), built
from LOLA/Kaguya SLDEM2015 (60S-60N) and the LOLA 60 m polar maps.

Output: `pipeline/out/horizons_global/`, 32 files (`horizons_32ppd_r0000.tif` ...), about
15-24 GB in total. Measured on a 10-core Mac CPU: about 2 hours for the whole Moon.
A GPU should be faster, but that hasn't been measured yet. Run the self-test first.

## Needs

- NVIDIA GPU with a recent driver (`nvidia-smi` works)
- Python 3.12 and git; about 25 GB free disk for the output
- PC plugged in, sleep disabled during the run

## Setup (PowerShell, from the repo root, branch `dan`)

If you already set up the repo for `GPU_RUN.md`, just `git pull` and skip to "Height map".

```powershell
git clone https://github.com/TheSpaceHub/lunar-planner.git
cd lunar-planner
git checkout dan
py -3.12 -m venv pipeline\.venv
pipeline\.venv\Scripts\python -m pip install --upgrade pip
pipeline\.venv\Scripts\python -m pip install -r pipeline\requirements.txt -r pipeline\requirements-gpu.txt
```

## Height map

Copy the file you were sent to `pipeline\out\terrain\moon_terrain_32ppd.tif`.

Or build it yourself: this downloads about 49 GB from NASA, then takes about 1 minute:

```powershell
pipeline\.venv\Scripts\python pipeline\steps\01_download.py dem_global
pipeline\.venv\Scripts\python pipeline\steps\13_global_horizons.py --build-terrain
```

## Run

Self-test (about 1 minute; must print `SELFTEST PASSED`):

```powershell
pipeline\.venv\Scripts\python pipeline\steps\13_global_horizons.py --selftest --backend cuda
```

The self-test compares GPU and CPU on real cells, including the poles and the date line. If the
polar 60 m maps are present, it also checks the geometry against the separate polar code in step 12.

Full run:

```powershell
pipeline\.venv\Scripts\python pipeline\steps\13_global_horizons.py --backend cuda
```

Progress at any time (second PowerShell window):

```powershell
pipeline\.venv\Scripts\python pipeline\steps\13_global_horizons.py --status
```

If the run stops (crash, reboot, Ctrl+C), run the same command again. Finished files are kept
and it continues with the next one. A file being written is named `.partial` until it is complete.

## When it's done

Send back the whole `pipeline\out\horizons_global\` folder (32 `.tif` files).

Check one point: `...\13_global_horizons.py --horizon-at -89.45,-137.0` prints its skyline.

## If something goes wrong

- `no CUDA GPU found`: update the NVIDIA driver; check `nvidia-smi`; reinstall
  `pip install "numba-cuda[cu12]"`.
- The self-test fails: stop and send the full output.
- The screen freezes or the driver resets: the script keeps each GPU launch around 0.5 s, so
  this shouldn't happen. If it does, send the output.
- No GPU at all: `--backend cpu` works too (about 2 hours on a 10-core CPU).

# Running the Sun/Earth visibility maps on an NVIDIA GPU (Windows)

`steps/12_visibility.py` computes, for every 120 m pixel from 75 deg to the pole, over the
18.6-year lunar cycle:

- mean visible fraction of the solar disc
- fraction of time any part of the Sun is visible
- darkness periods (Sun less than half visible): count, mean and longest duration in hours
- the same for Earth (comms blackout)
- mean power on a flat surface panel (W/m2)

It uses LOLA terrain and DE440 ephemeris only. The CUDA backend has the same maths as the CPU
backend; `--selftest` checks the two against each other on real pixels before any long run.

Tested on macOS with the CPU backend, and the CUDA kernels in Numba's CUDA simulator. A real GPU
run has not been done yet: run the self-test first.

## Needs

- NVIDIA GPU with a recent driver (CUDA 12 support; check with `nvidia-smi`)
- Python 3.12, git, about 10 GB free disk
- Keep the PC plugged in and set Windows not to sleep during the runs

## Steps (PowerShell, from the repo root, branch `dan`)

```powershell
git clone https://github.com/TheSpaceHub/lunar-planner.git
cd lunar-planner
git checkout dan

py -3.12 -m venv pipeline\.venv
pipeline\.venv\Scripts\python -m pip install --upgrade pip
pipeline\.venv\Scripts\python -m pip install -r pipeline\requirements.txt -r pipeline\requirements-gpu.txt
```

Data (about 3.9 GB from NASA, plus 45 MB of ephemeris kernels):

```powershell
pipeline\.venv\Scripts\python pipeline\steps\01_download.py ldem_60s_60m ldem_60s_60m_lbl ldem_60n_60m ldem_60n_60m_lbl
cd services\api
..\..\pipeline\.venv\Scripts\python tools_download_kernels.py
cd ..\..
```

Self-test (about 1 minute; must print `SELFTEST PASSED`):

```powershell
pipeline\.venv\Scripts\python pipeline\steps\12_visibility.py --selftest --backend cuda
```

Full runs, 18.6 years at 30-minute steps, south then north:

```powershell
pipeline\.venv\Scripts\python pipeline\steps\12_visibility.py south --res 120 --years 18.6 --step-min 30 --backend cuda
pipeline\.venv\Scripts\python pipeline\steps\12_visibility.py north --res 120 --years 18.6 --step-min 30 --backend cuda
```

Progress any time (second PowerShell window): `pipeline\.venv\Scripts\python pipeline\steps\12_visibility.py --status`

Outputs: `pipeline\out\visibility\visibility_south_120m.tif` and `visibility_north_120m.tif`
(float32 GeoTIFF, about 1-2 GB each, polar stereographic like the LOLA maps; band names inside).

## If something goes wrong

- `no CUDA GPU found`: update the NVIDIA driver; check `nvidia-smi` works; reinstall
  `pip install "numba-cuda[cu12]"`.
- Self-test fails with a difference: stop, and send the full output.
- A run stops: send the output and `--status`. Runs restart from the beginning (a 1-minute
  test first: add `--bbox 3000,-12000,9000,-6000 --years 1` to a run command).

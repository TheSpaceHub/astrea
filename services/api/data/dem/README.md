# Lunar DEM drop folder

Put LOLA polar `.LBL` / `.IMG` pairs here (or set `LUNAR_DEM_DIR` / use `pipeline/raw/dem/lola_polar`).

Expected names: `LDEM_875S_5M`, `LDEM_85S_10M`, `LDEM_80S_20M`, `LDEM_60S_60M`.

`/ephemeris` will then use DEM height for the observer. Skylines: run `pipeline/steps/04_horizons.py` (without `--demo`) and `--copy-api`.

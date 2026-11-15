# Lunar planner API — Cloud Run / container image.
# Build downloads NAIF DE440 kernels so requests never fetch them at runtime.
FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080 \
    WEB_CONCURRENCY=2 \
    OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMBA_NUM_THREADS=1

# rasterio's wheel links libexpat, which the slim image lacks.
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY tools_download_kernels.py .

# The spacecraft catalog lives outside services/api (packages/catalog/src/spacecraft.json), so the
# build context cannot reach it: deploy-cloudrun.sh copies it to app/spacecraft.json first. Without
# it /trajectory and /risk would fail at runtime, so refuse to build instead.
RUN test -f app/spacecraft.json || (echo "app/spacecraft.json missing: deploy with services/api/deploy-cloudrun.sh" >&2; exit 1)
ENV LUNAR_SPACECRAFT_CATALOG=/app/app/spacecraft.json

# ~45 MB DE440s + lunar frame kernels (NAIF)
RUN python tools_download_kernels.py

# Low-resolution maps for /mission/* (staged by deploy-cloudrun.sh): the pipeline steps plus a
# stride-10 skyline pack (~10 km cells), solved on the CPU. Step 12 reads the kernels from /app/kernels.
COPY mapdata ./pipeline
ENV LUNAR_PIPELINE_DIR=/app/pipeline \
    LUNAR_KERNELS_DIR=/app/kernels \
    MISSION_MAP_STRIDE=10 \
    MISSION_STORE_DIR=/tmp/mission_store \
    NUMBA_DISABLE_CUDA=1

EXPOSE 8080

# Cloud Run injects PORT; WEB_CONCURRENCY controls uvicorn workers.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers ${WEB_CONCURRENCY:-2}"]

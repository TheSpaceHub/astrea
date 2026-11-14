# Lunar planner API: container image for Google Cloud Run (or any container host).
# Build from services/api:  docker build -t lunar-planner-api .
# The NAIF kernels are downloaded at build time and baked into the image, so requests
# never download anything. Cloud Run sets $PORT (8080 by default).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8080

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

# Kernel download in its own layer: it only reruns when the kernel list changes.
COPY app/__init__.py app/__init__.py
COPY app/core/__init__.py app/core/kernels.py app/core/
COPY tools_download_kernels.py .
RUN python tools_download_kernels.py

COPY . .

RUN useradd --create-home --uid 10001 api && chown -R api /app
USER api

EXPOSE 8080
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT}"]

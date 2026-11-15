# Lunar planner API — Cloud Run / container image.
# Build downloads NAIF DE440 kernels so requests never fetch them at runtime.
FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080 \
    WEB_CONCURRENCY=2

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY tools_download_kernels.py .

# ~45 MB DE440s + lunar frame kernels (NAIF)
RUN python tools_download_kernels.py

EXPOSE 8080

# Cloud Run injects PORT; WEB_CONCURRENCY controls uvicorn workers.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers ${WEB_CONCURRENCY:-2}"]

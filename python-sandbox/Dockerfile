# python-sandbox: an isolated, internal-only execution service for model-authored analysis code.
#
# The same reasoning as doc-sandbox, with a stricter boundary: this container runs arbitrary Python
# produced by an LLM, so it must not share a process, network, or credential with the orchestrator.
# No database client, no provider key, no access to the documents volume. The orchestrator hands it
# bounded CSV text and receives stdout/stderr plus a handful of output files.
#
# Debian slim rather than Alpine: pandas/numpy/scipy/matplotlib wheels are manylinux, and musl is a
# recurring source of "it compiled but the wheel is missing" pain. The image is intentionally not
# tiny — a warm, pinned scientific stack is the product.
#
# Pinned versions, installed at build time only. runner.py's audit hook rejects runtime installs
# indirectly (no network, no subprocess); the image is the package allowlist.
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MPLBACKEND=Agg \
    PIP_NO_CACHE_DIR=1

RUN apt-get update && apt-get install -y --no-install-recommends \
      fonts-dejavu-core \
      libfreetype6 \
      libpng16-16 \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir \
      pandas==2.2.3 \
      numpy==2.1.3 \
      scipy==1.14.1 \
      matplotlib==3.9.2 \
      altair==5.5.0 \
      openpyxl==3.1.5 \
      pillow==11.0.0 \
      pyarrow==18.1.0

# Non-root, and no shell history or home directory to persist anything into.
RUN useradd --create-home --uid 10001 sandbox
WORKDIR /app
COPY runner.py server.py ./
RUN chown -R sandbox:sandbox /app
USER sandbox

EXPOSE 8789
CMD ["python3", "server.py"]

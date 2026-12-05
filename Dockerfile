FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=8090 \
    DATA_DIR=/data

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

# Gebruiker voor de app; /data is het enige schrijfbare pad.
RUN groupadd --system --gid 1000 app \
 && useradd --system --uid 1000 --gid app --no-create-home app \
 && mkdir -p /data/photos \
 && chown -R app:app /data

COPY app ./app
# Bouwtijdstip voor de versieregel rechtsonder (draait opnieuw zodra de code verandert).
RUN date -u +%Y-%m-%dT%H:%MZ > app/BUILD
COPY migrations ./migrations
COPY seed ./seed
COPY entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh

# Geen USER: de entrypoint start als root, zet /data goed (ook een bind mount) en start de app
# daarna als PUID:PGID (standaard 1000:1000). De app zelf draait dus nooit als root.
VOLUME ["/data"]
EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8090\")}/healthz', timeout=4)" || exit 1

ENTRYPOINT ["/entrypoint.sh"]
# Bewust zonder --proxy-headers: de app moet het echte peer-adres zien om thuisnetwerk
# en tunnel (cloudflared) van elkaar te onderscheiden. Zie app/auth.py.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --no-server-header"]

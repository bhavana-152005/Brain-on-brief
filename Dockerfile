FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

RUN useradd --create-home --uid 10001 bob \
    && mkdir -p /app/data \
    && chown -R bob:bob /app

USER bob

EXPOSE 8080

CMD ["sh", "-c", "uvicorn --app-dir backend api:app --host 0.0.0.0 --port ${PORT:-8080}"]

FROM oven/bun:1

WORKDIR /app

COPY package.json bun.lock tsconfig.json drizzle.config.ts ./
COPY apps ./apps
COPY adapters ./adapters
COPY packages ./packages
COPY docs ./docs
COPY README.md ./

RUN bun install --frozen-lockfile

ENV TALK_HOST=0.0.0.0
ENV TALK_PORT=7899
ENV TALK_DB=/data/talk.db

EXPOSE 7899

VOLUME ["/data"]

CMD ["bun", "run", "apps/broker/src/index.ts"]

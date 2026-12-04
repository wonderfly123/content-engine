# The frames container: Node (runs container/server.ts with its built-in type stripping) and Debian's ffmpeg,
# the same Debian ffmpeg the Modal frames worker uses. Built for linux/amd64 by `wrangler deploy`.
FROM node:24-bookworm-slim

# The last two checks fail the image build, not a job, if this ffmpeg cannot read iPhone HEVC over https.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && ffmpeg -hide_banner -decoders | grep -qw hevc \
 && ffmpeg -hide_banner -protocols | grep -qw https

WORKDIR /app
COPY package.json ./
COPY src/plan.ts ./src/plan.ts
COPY container/server.ts ./container/server.ts

ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "container/server.ts"]

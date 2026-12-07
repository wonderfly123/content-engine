# The render container: Node (runs container/server.ts with its built-in type stripping) and Debian's ffmpeg.
# Built for linux/amd64 by `wrangler deploy`.
FROM node:24-bookworm-slim

# The checks fail the image build, not a job, if this ffmpeg cannot read iPhone HEVC over https, tonemap HDR
# (zscale, tonemap), draw text (the drawtext filter, with Nimbus Sans Bold from fonts-urw-base35, a free Helvetica Bold
# clone: the opening text's font), or encode H.264 and AAC, or if heif-convert (libheif-examples: iPhone HEIC pictures
# added to a carousel, the `prepare` job) is missing.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates fonts-urw-base35 libheif-examples \
 && rm -rf /var/lib/apt/lists/* \
 && ffmpeg -hide_banner -decoders | grep -qw hevc \
 && ffmpeg -hide_banner -protocols | grep -qw https \
 && ffmpeg -hide_banner -filters | grep -qw zscale \
 && ffmpeg -hide_banner -filters | grep -qw tonemap \
 && ffmpeg -hide_banner -encoders | grep -qw libx264 \
 && ffmpeg -hide_banner -encoders | grep -qw aac \
 && ffmpeg -hide_banner -filters | grep -qw drawtext \
 && test -f /usr/share/fonts/opentype/urw-base35/NimbusSans-Bold.otf \
 && command -v heif-convert

WORKDIR /app
COPY package.json ./
COPY src/contract.ts src/links.ts src/plan.ts src/report.ts src/runtime.ts src/shot-cache.ts src/text.ts src/transcribe.ts src/pictures.ts src/prepare.ts ./src/
COPY container/server.ts container/jobs.ts container/cached-shots.ts container/exec.ts container/shared.ts container/report.ts container/transcribe.ts container/pictures.ts container/prepare.ts ./container/

ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "container/server.ts"]

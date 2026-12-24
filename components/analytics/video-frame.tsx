/** A still frame of a video, for a post that has no picture. */
export function VideoFrame({ src, className }: { src: string; className: string }) {
  return <video src={`${src}#t=1`} muted playsInline preload="metadata" aria-hidden="true" className={className} />;
}

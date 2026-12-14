import type { NextConfig } from "next";

const config: NextConfig = {
  experimental: {
    serverActions: { bodySizeLimit: "10mb" },
  },
  // ffprobe-installer ships a `require(path)` for its platform binary that
  // Webpack must not try to bundle. `sharp` is a native libvips binding and
  // must stay external on the server runtime.
  // Chats used to live at /conversations; old links (texts, bookmarks) keep working.
  async redirects() {
    return [
      { source: "/conversations", destination: "/chats", permanent: true },
      { source: "/conversations/:id", destination: "/chats/:id", permanent: true },
      // The Scheduled page is the Calendar now. Next.js passes the query string through (?post=<id> opens that post).
      { source: "/instagram/scheduled", destination: "/calendar", permanent: false },
    ];
  },
  serverExternalPackages: ["@ffprobe-installer/ffprobe", "sharp", "heic-convert"],
  // The installer picks its platform binary with a computed require, which file tracing cannot
  // follow; without this the Linux binary is left out of the Vercel functions that probe uploads.
  outputFileTracingIncludes: {
    "/api/assets/**": ["./node_modules/@ffprobe-installer/linux-x64/**"],
    "/api/assets": ["./node_modules/@ffprobe-installer/linux-x64/**"],
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "*.public.blob.vercel-storage.com" },
      { protocol: "https", hostname: "scontent.cdninstagram.com" },
      { protocol: "https", hostname: "*.fbcdn.net" },
    ],
  },
};

export default config;

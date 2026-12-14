import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "صحبي — مساعدك المالي الشخصي",
    short_name: "صحبي",
    description:
      "قل لصحبي اللي حصل في يومك — يرتب دخلك ومصاريفك والتزاماتك بالعامية المصرية والذكاء الاصطناعي",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    // Warm Arabic Editorial identity (see design-system/sahby/MASTER.md)
    background_color: "#F6F1E7",
    theme_color: "#0E5C43",
    lang: "ar",
    dir: "rtl",
    categories: ["finance", "productivity", "utilities"],
    icons: [
      {
        src: "/logo.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: "/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
// Reader-facing names for the four sources.
import type { DigestItem } from "./digestSchema.js";

export const SOURCE_NAMES: Record<DigestItem["source"], string> = {
  hn: "Hacker News",
  arxiv: "arXiv",
  github: "GitHub",
  devto: "Dev.to",
};

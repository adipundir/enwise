import { Landing } from "@/components/landing";

// Prerendered; revalidated daily (the footer shows the current year).
export const revalidate = 86400;

export default function Home() {
  return <Landing />;
}

import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export default function BackofficeLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-[#07090d] text-zinc-100 antialiased">
      {children}
    </div>
  );
}

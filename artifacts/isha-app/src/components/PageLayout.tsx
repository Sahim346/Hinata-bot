import { ReactNode } from "react";
import { Navigation } from "./Navigation";
import { motion } from "framer-motion";

interface PageLayoutProps {
  children: ReactNode;
  title?: string;
  hideHeader?: boolean;
}

export function PageLayout({ children, title, hideHeader = false }: PageLayoutProps) {
  return (
    <div className="min-h-screen bg-background relative flex">
      {/* Abstract Background Texture */}
      <div className="fixed inset-0 z-0 opacity-10 pointer-events-none mix-blend-screen">
        <img 
          src={`${import.meta.env.BASE_URL}images/bg-texture.png`} 
          alt="" 
          className="w-full h-full object-cover"
        />
      </div>

      <Navigation />

      <main className="flex-1 md:ml-20 lg:ml-64 relative z-10 flex flex-col min-h-screen pb-24 md:pb-0">
        {!hideHeader && title && (
          <header className="sticky top-0 z-30 glass-panel border-b border-white/5 px-6 py-4">
            <h1 className="font-display text-3xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white to-white/70">
              {title}
            </h1>
          </header>
        )}
        
        <motion.div 
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
          className="flex-1 flex flex-col w-full h-full"
        >
          {children}
        </motion.div>
      </main>
    </div>
  );
}

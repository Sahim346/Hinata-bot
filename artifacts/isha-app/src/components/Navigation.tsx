import { Link, useLocation } from "wouter";
import { MessageCircleHeart, Music, Video, Image as ImageIcon, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { path: "/", icon: MessageCircleHeart, label: "Chat" },
  { path: "/ytm", icon: Music, label: "Music" },
  { path: "/ytv", icon: Video, label: "Video" },
  { path: "/imagine", icon: ImageIcon, label: "Imagine" },
  { path: "/commands", icon: Sparkles, label: "Commands" },
];

export function Navigation() {
  const [location] = useLocation();

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex flex-col w-20 lg:w-64 border-r border-white/5 glass-panel h-screen fixed left-0 top-0 z-40 py-8 items-center lg:items-stretch">
        <div className="flex flex-col items-center lg:flex-row lg:items-center lg:px-6 mb-12 gap-3">
          <div className="w-12 h-12 rounded-full overflow-hidden border-2 border-primary shadow-[0_0_15px_rgba(200,50,150,0.5)]">
            <img 
              src={`${import.meta.env.BASE_URL}images/isha-avatar.png`} 
              alt="Isha" 
              className="w-full h-full object-cover"
            />
          </div>
          <h2 className="font-display text-2xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-primary to-accent hidden lg:block">
            Isha
          </h2>
        </div>

        <nav className="flex flex-col gap-4 w-full px-3 lg:px-4">
          {NAV_ITEMS.map((item) => {
            const isActive = location === item.path;
            const Icon = item.icon;
            return (
              <Link 
                key={item.path} 
                href={item.path}
                className={cn(
                  "flex items-center justify-center lg:justify-start gap-4 p-3 lg:px-4 lg:py-3 rounded-2xl transition-all duration-300 group",
                  isActive 
                    ? "bg-primary/20 text-primary shadow-[inset_0_0_20px_rgba(200,50,150,0.2)] border border-primary/30" 
                    : "text-muted-foreground hover:bg-white/5 hover:text-foreground border border-transparent"
                )}
              >
                <Icon className={cn("w-6 h-6 transition-transform duration-300", isActive ? "scale-110" : "group-hover:scale-110")} />
                <span className="hidden lg:block font-medium">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </aside>

      {/* Mobile Bottom Nav */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-50 glass-panel border-t border-white/10 px-6 py-3 pb-safe">
        <div className="flex justify-between items-center max-w-md mx-auto">
          {NAV_ITEMS.map((item) => {
            const isActive = location === item.path;
            const Icon = item.icon;
            return (
              <Link 
                key={item.path} 
                href={item.path}
                className="flex flex-col items-center gap-1 relative group p-2"
              >
                {isActive && (
                  <span className="absolute -top-3 w-1 h-1 bg-primary rounded-full shadow-[0_0_8px_2px_rgba(200,50,150,0.8)]" />
                )}
                <Icon className={cn(
                  "w-6 h-6 transition-all duration-300",
                  isActive ? "text-primary scale-110 drop-shadow-[0_0_8px_rgba(200,50,150,0.5)]" : "text-muted-foreground group-hover:text-foreground"
                )} />
                <span className={cn(
                  "text-[10px] font-medium transition-colors",
                  isActive ? "text-primary" : "text-muted-foreground"
                )}>{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}

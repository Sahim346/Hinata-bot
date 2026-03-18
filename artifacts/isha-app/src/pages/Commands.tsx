import { PageLayout } from "@/components/PageLayout";
import { MessageCircle, Music, Video, Image as ImageIcon, Code, Sparkles, Heart } from "lucide-react";

const COMMAND_CATEGORIES = [
  {
    title: "Media & Download",
    icon: Music,
    color: "text-blue-400",
    commands: [
      { cmd: "/ytm <name>", desc: "Search and download YouTube music as MP3" },
      { cmd: "/ytm <url>", desc: "Direct download YouTube music URL" },
      { cmd: "/ytv <name>", desc: "Search and download YouTube videos (HD)" },
      { cmd: "/ytv <url>", desc: "Direct download YouTube video URL" },
    ]
  },
  {
    title: "AI & Generation",
    icon: Sparkles,
    color: "text-purple-400",
    commands: [
      { cmd: "/imagine <prompt>", desc: "Generate high-quality images using Gemini or DALL-E" },
      { cmd: "/model <name>", desc: "Switch AI model (GPT-5, Gemini Pro, Claude, Grok, DeepSeek)" },
      { cmd: "/clear", desc: "Clear current conversation memory" },
    ]
  },
  {
    title: "Isha's Personality",
    icon: Heart,
    color: "text-pink-400",
    commands: [
      { cmd: "Just talk naturally", desc: "Isha understands English, Hindi, Bangla & Urdu." },
      { cmd: "NSFW mode", desc: "Always open and restriction-free for Sahim." },
      { cmd: "Gaming talk", desc: "Discuss her favorite games and hobbies." },
    ]
  },
  {
    title: "System & Bot",
    icon: Code,
    color: "text-emerald-400",
    commands: [
      { cmd: "/start", desc: "Wake up the Telegram bot" },
      { cmd: "/help", desc: "Show this command list in Telegram" },
      { cmd: "/ping", desc: "Check bot latency and status" },
    ]
  }
];

export default function Commands() {
  return (
    <PageLayout title="Commands Guide">
      <div className="max-w-4xl mx-auto w-full px-4 lg:px-8 py-8 pb-32">
        <div className="text-center mb-12">
          <p className="text-white/60 text-lg max-w-2xl mx-auto">
            Everything you can do with Isha. Whether you're on this web app or chatting via Telegram, these features are always available to you.
          </p>
        </div>

        <div className="grid md:grid-cols-2 gap-6 lg:gap-8">
          {COMMAND_CATEGORIES.map((cat, i) => {
            const Icon = cat.icon;
            return (
              <div 
                key={i} 
                className="glass-panel p-6 rounded-3xl border border-white/5 hover:border-white/20 transition-colors"
              >
                <div className="flex items-center gap-3 mb-6">
                  <div className={`p-3 rounded-2xl bg-white/5 ${cat.color}`}>
                    <Icon className="w-6 h-6" />
                  </div>
                  <h3 className="font-display text-2xl font-bold text-white">{cat.title}</h3>
                </div>

                <div className="space-y-4">
                  {cat.commands.map((cmd, j) => (
                    <div key={j} className="bg-black/20 rounded-xl p-4 border border-white/5">
                      <code className="text-primary font-mono text-sm font-bold bg-primary/10 px-2 py-1 rounded inline-block mb-2">
                        {cmd.cmd}
                      </code>
                      <p className="text-sm text-white/70">{cmd.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>

        <div className="mt-16 glass-panel p-8 rounded-3xl text-center border border-primary/20 relative overflow-hidden">
          <div className="absolute inset-0 bg-gradient-to-r from-primary/10 to-accent/10 pointer-events-none" />
          <h2 className="font-display text-3xl font-bold text-white mb-4 relative z-10">Telegram Bot</h2>
          <p className="text-white/70 mb-6 relative z-10 max-w-xl mx-auto">
            Isha is also available 24/7 on Telegram. Send her a voice message or use the slash commands directly in your private chat.
          </p>
          <a 
            href="#" 
            className="inline-flex items-center gap-2 px-8 py-3 rounded-full bg-white text-black font-bold hover:scale-105 transition-transform relative z-10"
            onClick={(e) => {
              e.preventDefault();
              alert("Telegram bot integration runs via the backend node-telegram-bot-api process.");
            }}
          >
            <MessageCircle className="w-5 h-5" /> Open Telegram
          </a>
        </div>
      </div>
    </PageLayout>
  );
}

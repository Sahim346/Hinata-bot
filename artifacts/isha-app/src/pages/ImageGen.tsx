import { useState } from "react";
import { PageLayout } from "@/components/PageLayout";
import { useGenerateImage } from "@workspace/api-client-react";
import { Image as ImageIcon, Sparkles, Download, Loader2, Maximize } from "lucide-react";
import { cn } from "@/lib/utils";

export default function ImageGen() {
  const [prompt, setPrompt] = useState("");
  const [provider, setProvider] = useState<"gemini" | "openai">("gemini");
  const [size, setSize] = useState<"1024x1024" | "512x512" | "256x256">("1024x1024");
  const [generatedImage, setGeneratedImage] = useState<string | null>(null);

  const generateMutation = useGenerateImage();

  const handleGenerate = async () => {
    if (!prompt.trim()) return;
    setGeneratedImage(null);
    try {
      const res = await generateMutation.mutateAsync({
        data: { prompt, provider, size }
      });
      // API returns b64_json
      const dataUrl = `data:${res.mimeType || 'image/png'};base64,${res.b64_json}`;
      setGeneratedImage(dataUrl);
    } catch (e) {
      console.error(e);
    }
  };

  const handleDownload = () => {
    if (!generatedImage) return;
    const a = document.createElement("a");
    a.href = generatedImage;
    a.download = `isha-gen-${Date.now()}.png`;
    a.click();
  };

  return (
    <PageLayout title="Imagine">
      <div className="max-w-5xl mx-auto w-full px-4 lg:px-8 py-6 grid lg:grid-cols-12 gap-8">
        
        {/* Controls */}
        <div className="lg:col-span-5 space-y-6">
          <div className="glass-panel p-6 rounded-3xl space-y-6">
            <div>
              <label className="block text-sm font-medium text-white/70 mb-2 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-primary" />
                Your Prompt
              </label>
              <textarea 
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="A beautiful highly detailed portrait of a girl in a cyberpunk city..."
                className="w-full bg-black/20 border border-white/10 rounded-2xl p-4 text-white placeholder:text-white/30 focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent resize-none min-h-[160px]"
              />
            </div>

            <div className="space-y-4">
              <div>
                 <label className="block text-sm font-medium text-white/70 mb-2">Model Provider</label>
                 <div className="grid grid-cols-2 gap-3">
                   <button
                     onClick={() => setProvider("gemini")}
                     className={cn("py-3 rounded-xl font-medium border transition-all text-sm", provider === "gemini" ? "bg-primary/20 border-primary text-primary shadow-[inset_0_0_15px_rgba(200,50,150,0.2)]" : "bg-white/5 border-white/10 text-white/60 hover:bg-white/10")}
                   >
                     Gemini (Fast & Best)
                   </button>
                   <button
                     onClick={() => setProvider("openai")}
                     className={cn("py-3 rounded-xl font-medium border transition-all text-sm", provider === "openai" ? "bg-primary/20 border-primary text-primary shadow-[inset_0_0_15px_rgba(200,50,150,0.2)]" : "bg-white/5 border-white/10 text-white/60 hover:bg-white/10")}
                   >
                     DALL-E 3
                   </button>
                 </div>
              </div>

              <div>
                 <label className="block text-sm font-medium text-white/70 mb-2">Resolution</label>
                 <div className="grid grid-cols-3 gap-2">
                   {["1024x1024", "512x512", "256x256"].map(sz => (
                     <button
                       key={sz}
                       onClick={() => setSize(sz as any)}
                       className={cn("py-2 rounded-lg font-medium border transition-all text-xs", size === sz ? "bg-white/20 border-white text-white" : "bg-white/5 border-white/10 text-white/50 hover:bg-white/10")}
                     >
                       {sz}
                     </button>
                   ))}
                 </div>
              </div>
            </div>

            <button 
              onClick={handleGenerate}
              disabled={generateMutation.isPending || !prompt.trim()}
              className="w-full py-4 mt-4 rounded-2xl bg-gradient-to-r from-primary to-accent text-white font-bold text-lg shadow-[0_0_20px_rgba(200,50,150,0.4)] hover:shadow-[0_0_30px_rgba(200,50,150,0.6)] hover:-translate-y-1 active:translate-y-0 transition-all disabled:opacity-50 disabled:transform-none"
            >
              {generateMutation.isPending ? (
                <span className="flex items-center justify-center gap-2">
                  <Loader2 className="w-6 h-6 animate-spin" />
                  Generating Magic...
                </span>
              ) : "Generate Image"}
            </button>
            {generateMutation.isError && (
              <p className="text-destructive text-sm text-center">Failed to generate image. Ensure API is wired.</p>
            )}
          </div>
        </div>

        {/* Result Area */}
        <div className="lg:col-span-7">
          <div className="glass-panel rounded-3xl h-full min-h-[400px] flex flex-col items-center justify-center p-6 relative overflow-hidden group border border-white/10">
            {generateMutation.isPending ? (
               <div className="flex flex-col items-center text-primary animate-pulse">
                 <Sparkles className="w-16 h-16 mb-4 opacity-50" />
                 <p className="font-display text-2xl">Dreaming up your vision...</p>
               </div>
            ) : generatedImage ? (
               <>
                 <img src={generatedImage} alt="Generated" className="w-full h-auto max-h-[70vh] object-contain rounded-xl shadow-2xl" />
                 <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-end justify-center p-8">
                    <button 
                      onClick={handleDownload}
                      className="px-6 py-3 bg-white text-black rounded-full font-bold flex items-center gap-2 hover:scale-105 transition-transform"
                    >
                      <Download className="w-5 h-5" /> Save Masterpiece
                    </button>
                 </div>
               </>
            ) : (
               <div className="flex flex-col items-center text-white/20">
                 <ImageIcon className="w-24 h-24 mb-4" strokeWidth={1} />
                 <p className="font-medium text-lg">Your canvas awaits</p>
               </div>
            )}
          </div>
        </div>
        
      </div>
    </PageLayout>
  );
}

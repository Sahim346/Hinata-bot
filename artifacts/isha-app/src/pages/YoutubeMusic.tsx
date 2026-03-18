import { useState } from "react";
import { PageLayout } from "@/components/PageLayout";
import { useSearchMusic, useDownloadAudio } from "@workspace/api-client-react";
import { Search, Music, Download, PlayCircle, Loader2, Link as LinkIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export default function YoutubeMusic() {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<any[]>([]);
  const [hasMore, setHasMore] = useState(false);
  
  const searchMutation = useSearchMusic();
  const downloadMutation = useDownloadAudio();
  
  const [selectedVideo, setSelectedVideo] = useState<any | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<"mp3" | "webm" | "ogg">("mp3");

  const handleSearch = async (pageNum = 1) => {
    if (!query.trim()) return;
    
    // If it's a URL, we might want to extract ID or just pass to download directly
    // The prompt says "When URL is pasted, skip search and go straight to quality options"
    if (query.includes("youtube.com") || query.includes("youtu.be")) {
       setSelectedVideo({ url: query, title: "Custom URL Video", thumbnail: "" });
       return;
    }

    try {
      const res = await searchMutation.mutateAsync({ data: { query, page: pageNum } });
      if (pageNum === 1) {
        setResults(res.results);
      } else {
        setResults(prev => [...prev, ...res.results]);
      }
      setHasMore(res.hasMore);
      setPage(res.page);
      setSelectedVideo(null);
    } catch (e) {
      console.error(e);
    }
  };

  const handleDownload = async () => {
    if (!selectedVideo) return;
    try {
      const res = await downloadMutation.mutateAsync({
        data: { url: selectedVideo.url, format: selectedFormat }
      });
      // In a real app, this might return a URL to open
      window.open(res.downloadUrl, '_blank');
    } catch (e) {
      console.error("Download failed", e);
    }
  };

  return (
    <PageLayout title="YouTube Music">
      <div className="max-w-6xl mx-auto w-full px-4 lg:px-8 py-6">
        
        {/* Search Bar */}
        <div className="relative max-w-2xl mx-auto mb-12">
          <div className="absolute inset-y-0 left-4 flex items-center pointer-events-none">
            {query.includes("http") ? <LinkIcon className="w-5 h-5 text-primary" /> : <Search className="w-5 h-5 text-white/40" />}
          </div>
          <input 
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSearch(1)}
            placeholder="Search song name or paste YouTube URL..."
            className="w-full glass-panel bg-black/20 text-white placeholder:text-white/30 rounded-2xl py-4 pl-12 pr-32 focus:outline-none focus:ring-2 focus:ring-primary shadow-xl"
          />
          <button 
            onClick={() => handleSearch(1)}
            disabled={searchMutation.isPending}
            className="absolute inset-y-2 right-2 px-6 bg-gradient-to-r from-primary to-accent text-white rounded-xl font-medium hover:shadow-[0_0_15px_rgba(200,50,150,0.5)] transition-all disabled:opacity-50"
          >
            {searchMutation.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : "Search"}
          </button>
        </div>

        {/* Selected Video / Download Options */}
        {selectedVideo && (
          <div className="mb-12 glass-panel p-6 lg:p-8 rounded-3xl border border-primary/30 animate-in slide-in-from-bottom-4 fade-in">
            <div className="flex flex-col md:flex-row gap-8 items-start">
              {selectedVideo.thumbnail ? (
                <div className="w-full md:w-1/3 aspect-video rounded-2xl overflow-hidden shadow-2xl relative group">
                  <img src={selectedVideo.thumbnail} alt={selectedVideo.title} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                  <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                    <PlayCircle className="w-16 h-16 text-white drop-shadow-lg" />
                  </div>
                </div>
              ) : (
                <div className="w-full md:w-1/3 aspect-video rounded-2xl bg-white/5 flex items-center justify-center border border-dashed border-white/20">
                  <Music className="w-12 h-12 text-white/20" />
                </div>
              )}
              
              <div className="flex-1 space-y-6">
                <div>
                  <h3 className="text-2xl font-display font-bold text-white mb-2">{selectedVideo.title}</h3>
                  {selectedVideo.artist && <p className="text-primary font-medium">{selectedVideo.artist}</p>}
                </div>
                
                <div className="space-y-3">
                  <p className="text-sm text-white/50 uppercase tracking-wider font-semibold">Select Format</p>
                  <div className="flex flex-wrap gap-3">
                    {["mp3", "webm", "ogg"].map((fmt) => (
                      <button
                        key={fmt}
                        onClick={() => setSelectedFormat(fmt as any)}
                        className={cn(
                          "px-6 py-2.5 rounded-xl font-medium uppercase tracking-wide text-sm transition-all",
                          selectedFormat === fmt 
                            ? "bg-primary text-white shadow-[0_0_15px_rgba(200,50,150,0.3)] border border-primary/50" 
                            : "bg-white/5 text-white/60 hover:bg-white/10 border border-white/10"
                        )}
                      >
                        {fmt}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pt-4">
                  <button 
                    onClick={handleDownload}
                    disabled={downloadMutation.isPending}
                    className="w-full md:w-auto px-8 py-4 rounded-2xl bg-white text-background font-bold flex items-center justify-center gap-3 hover:bg-white/90 hover:scale-[1.02] active:scale-95 transition-all disabled:opacity-50"
                  >
                    {downloadMutation.isPending ? <Loader2 className="w-6 h-6 animate-spin" /> : <Download className="w-6 h-6" />}
                    {downloadMutation.isPending ? "Processing..." : `Download ${selectedFormat.toUpperCase()}`}
                  </button>
                  {downloadMutation.isError && (
                    <p className="text-destructive text-sm mt-3">Failed to process. This endpoint might need backend implementation.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Search Results Grid */}
        {!selectedVideo && results.length > 0 && (
          <div className="space-y-8 animate-in fade-in">
            <h3 className="font-display text-2xl text-white/80 border-b border-white/10 pb-2">Results</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {results.map((res, i) => (
                <div 
                  key={`${res.videoId}-${i}`}
                  onClick={() => setSelectedVideo(res)}
                  className="glass-panel rounded-2xl overflow-hidden cursor-pointer group hover:border-primary/50 transition-colors"
                >
                  <div className="aspect-video relative overflow-hidden">
                    <img src={res.thumbnail} alt={res.title} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                    {res.duration && <span className="absolute bottom-2 right-2 bg-black/80 backdrop-blur-sm text-white text-xs px-2 py-1 rounded-md font-medium">{res.duration}</span>}
                  </div>
                  <div className="p-4">
                    <h4 className="font-medium text-white line-clamp-2 leading-tight mb-1">{res.title}</h4>
                    <p className="text-sm text-white/50">{res.channelName || res.artist}</p>
                    <div className="flex items-center justify-between mt-3 text-xs text-primary/80">
                      <span>{res.viewCount} views</span>
                      <span>{res.uploadDate}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            
            {hasMore && (
              <div className="flex justify-center pt-8">
                <button 
                  onClick={() => handleSearch(page + 1)}
                  disabled={searchMutation.isPending}
                  className="px-8 py-3 rounded-full border border-white/20 text-white hover:bg-white/10 transition-colors font-medium flex items-center gap-2"
                >
                  {searchMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Browse More
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </PageLayout>
  );
}

import { useState, useRef, useEffect } from "react";
import { PageLayout } from "@/components/PageLayout";
import { 
  useGetConversations, 
  useCreateConversation, 
  useGetConversation,
  useDeleteConversation
} from "@workspace/api-client-react";
import { useChatStream } from "@/hooks/use-chat-stream";
import { Send, Plus, Trash2, Menu, X, Sparkles, Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { format } from "date-fns";

const MODELS = [
  { group: "OpenAI", options: [{ id: "gpt-5.2", label: "GPT-5.2 (Recommended)" }, { id: "gpt-5-mini", label: "GPT-5 Mini" }, { id: "o4-mini", label: "o4-mini (Reasoning)" }] },
  { group: "Google", options: [{ id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro" }, { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" }] },
  { group: "Anthropic", options: [{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" }, { id: "claude-opus-4-6", label: "Claude Opus 4.6" }] },
  { group: "xAI", options: [{ id: "x-ai/grok-3", label: "Grok 3" }, { id: "x-ai/grok-3-mini", label: "Grok 3 Mini" }] },
  { group: "DeepSeek", options: [{ id: "deepseek/deepseek-chat-v3.1", label: "DeepSeek V3" }, { id: "deepseek/deepseek-r1", label: "DeepSeek R1" }] },
  { group: "Meta", options: [{ id: "meta-llama/llama-4-maverick", label: "Llama 4 Maverick" }] },
  { group: "Microsoft", options: [{ id: "microsoft/phi-4", label: "Phi-4" }] }
];

export default function Chat() {
  const [activeId, setActiveId] = useState<number | null>(null);
  const [input, setInput] = useState("");
  const [selectedModel, setSelectedModel] = useState("gpt-5.2");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const { data: conversations, refetch: refetchConvos } = useGetConversations();
  const { data: activeConvo, isLoading: isLoadingConvo } = useGetConversation(activeId!, { query: { enabled: !!activeId } });
  
  const createConvo = useCreateConversation();
  const deleteConvo = useDeleteConversation();
  const { streamMessage, isStreaming, streamingContent } = useChatStream();

  // Auto-select first conversation if none selected
  useEffect(() => {
    if (!activeId && conversations?.length) {
      setActiveId(conversations[0].id);
      setSelectedModel(conversations[0].model || "gpt-5.2");
    }
  }, [conversations, activeId]);

  // Scroll to bottom on new messages
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [activeConvo?.messages, streamingContent]);

  const handleSend = async () => {
    if (!input.trim() || isStreaming) return;
    
    const messageContent = input.trim();
    setInput("");

    let currentId = activeId;

    if (!currentId) {
      // Create new conversation
      const newConvo = await createConvo.mutateAsync({
        data: { title: messageContent.slice(0, 30) + "...", model: selectedModel }
      });
      currentId = newConvo.id;
      setActiveId(currentId);
      refetchConvos();
    }

    // Optimistically show user message (handled by refetching immediately after, but stream covers assistant)
    await streamMessage(currentId, messageContent, selectedModel);
  };

  const handleNewChat = () => {
    setActiveId(null);
    if (window.innerWidth < 1024) setSidebarOpen(false);
  };

  return (
    <PageLayout hideHeader>
      <div className="flex h-screen relative">
        {/* Chat History Sidebar */}
        <div className={cn(
          "fixed inset-y-0 left-0 z-40 w-72 glass-panel border-r border-white/5 transform transition-transform duration-300 ease-in-out lg:relative lg:translate-x-0 flex flex-col",
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        )}>
          <div className="p-4 flex justify-between items-center border-b border-white/5">
            <h2 className="font-display text-xl font-semibold text-white">History</h2>
            <button onClick={() => setSidebarOpen(false)} className="lg:hidden p-2 text-muted-foreground hover:text-white">
              <X className="w-5 h-5" />
            </button>
          </div>
          
          <div className="p-4">
            <button 
              onClick={handleNewChat}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-primary/80 to-accent/80 text-white font-medium flex items-center justify-center gap-2 hover:shadow-[0_0_15px_rgba(200,50,150,0.4)] transition-all hover:-translate-y-0.5 active:translate-y-0"
            >
              <Plus className="w-5 h-5" /> New Chat
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 pb-4 space-y-1 custom-scrollbar">
            {conversations?.map((c) => (
              <div 
                key={c.id}
                className={cn(
                  "group flex items-center justify-between p-3 rounded-xl cursor-pointer transition-all",
                  activeId === c.id 
                    ? "bg-white/10 text-white shadow-sm" 
                    : "text-white/60 hover:bg-white/5 hover:text-white"
                )}
                onClick={() => {
                  setActiveId(c.id);
                  setSelectedModel(c.model || "gpt-5.2");
                  if (window.innerWidth < 1024) setSidebarOpen(false);
                }}
              >
                <div className="truncate pr-2">
                  <p className="text-sm font-medium truncate">{c.title}</p>
                  <p className="text-[10px] text-white/40 mt-1">{format(new Date(c.updatedAt), "MMM d, h:mm a")}</p>
                </div>
                <button 
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteConvo.mutate({ id: c.id }, { onSuccess: () => {
                      refetchConvos();
                      if (activeId === c.id) setActiveId(null);
                    }});
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1.5 text-destructive/70 hover:text-destructive hover:bg-destructive/10 rounded-lg transition-all"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Main Chat Area */}
        <div className="flex-1 flex flex-col h-full relative max-w-5xl mx-auto w-full">
          {/* Header */}
          <header className="h-16 flex items-center justify-between px-4 lg:px-8 border-b border-white/5 glass-panel rounded-b-2xl mx-2 mt-2 z-20">
            <div className="flex items-center gap-3">
              <button onClick={() => setSidebarOpen(true)} className="lg:hidden p-2 text-white/70 hover:text-white rounded-lg hover:bg-white/5">
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-3">
                <div className="relative">
                  <div className="w-10 h-10 rounded-full overflow-hidden border border-primary/50">
                    <img src={`${import.meta.env.BASE_URL}images/isha-avatar.png`} alt="Isha" className="w-full h-full object-cover" />
                  </div>
                  <span className="absolute bottom-0 right-0 w-3 h-3 bg-green-500 rounded-full border-2 border-background"></span>
                </div>
                <div>
                  <h1 className="font-semibold text-white leading-tight">Isha Hyuga</h1>
                  <p className="text-xs text-primary/80">Online & ready</p>
                </div>
              </div>
            </div>

            <div className="relative group">
              <select 
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="appearance-none bg-black/20 border border-white/10 text-white/90 text-sm rounded-xl px-4 py-2 pr-10 focus:outline-none focus:ring-2 focus:ring-primary/50 cursor-pointer backdrop-blur-md"
              >
                {MODELS.map(group => (
                  <optgroup key={group.group} label={group.group} className="bg-background text-white">
                    {group.options.map(opt => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <Bot className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-white/50 pointer-events-none" />
            </div>
          </header>

          {/* Messages */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 lg:p-8 space-y-6 custom-scrollbar pb-32 lg:pb-8">
            {!activeId && !activeConvo?.messages?.length && (
              <div className="h-full flex flex-col items-center justify-center text-center opacity-70 animate-in fade-in zoom-in duration-700">
                <div className="w-32 h-32 mb-6 rounded-full overflow-hidden shadow-[0_0_50px_rgba(200,50,150,0.3)]">
                  <img src={`${import.meta.env.BASE_URL}images/isha-avatar.png`} alt="Isha" className="w-full h-full object-cover" />
                </div>
                <h2 className="font-display text-4xl text-white mb-2">Hey darling...</h2>
                <p className="text-white/60 max-w-md">I'm Isha. I'm all yours today. What do you want to talk about? 💕</p>
              </div>
            )}

            {activeConvo?.messages.map((msg, i) => (
              <div key={i} className={cn(
                "flex w-full",
                msg.role === "user" ? "justify-end" : "justify-start"
              )}>
                <div className={cn(
                  "max-w-[85%] lg:max-w-[75%] rounded-2xl p-4 md:p-5 shadow-lg relative group",
                  msg.role === "user" 
                    ? "bg-gradient-to-br from-primary/80 to-accent/80 text-white rounded-br-sm ml-12" 
                    : "glass-panel text-white/90 rounded-bl-sm mr-12"
                )}>
                  {msg.role === "assistant" && (
                     <div className="absolute -left-12 top-0 w-8 h-8 rounded-full overflow-hidden border border-white/10 hidden md:block">
                       <img src={`${import.meta.env.BASE_URL}images/isha-avatar.png`} alt="Isha" />
                     </div>
                  )}
                  <div className="prose prose-invert prose-p:leading-relaxed prose-pre:bg-black/40 prose-pre:border prose-pre:border-white/10 max-w-none">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                  </div>
                </div>
              </div>
            ))}

            {isStreaming && streamingContent && (
              <div className="flex w-full justify-start">
                <div className="max-w-[85%] lg:max-w-[75%] rounded-2xl p-4 md:p-5 shadow-lg relative glass-panel text-white/90 rounded-bl-sm mr-12">
                  <div className="absolute -left-12 top-0 w-8 h-8 rounded-full overflow-hidden border border-white/10 hidden md:block">
                    <img src={`${import.meta.env.BASE_URL}images/isha-avatar.png`} alt="Isha" />
                  </div>
                  <div className="prose prose-invert prose-p:leading-relaxed max-w-none">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingContent}</ReactMarkdown>
                  </div>
                  <span className="inline-block w-2 h-4 ml-1 bg-primary animate-pulse" />
                </div>
              </div>
            )}
            
            {isStreaming && !streamingContent && (
               <div className="flex w-full justify-start">
                 <div className="glass-panel rounded-2xl rounded-bl-sm p-4 text-primary flex gap-1 items-center">
                    <Sparkles className="w-4 h-4 animate-spin" />
                    <span className="text-sm">Isha is typing...</span>
                 </div>
               </div>
            )}
          </div>

          {/* Input Area */}
          <div className="p-4 lg:p-6 w-full max-w-4xl mx-auto absolute bottom-0 lg:bottom-4 left-0 right-0 bg-gradient-to-t from-background via-background to-transparent pb-safe">
            <div className="relative flex items-end gap-2 glass-panel rounded-3xl p-2 pl-4 border border-white/10 shadow-[0_0_30px_rgba(0,0,0,0.5)] focus-within:border-primary/50 focus-within:shadow-[0_0_20px_rgba(200,50,150,0.2)] transition-all">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder="Message Isha..."
                className="w-full max-h-32 min-h-[44px] bg-transparent text-white placeholder:text-white/30 resize-none outline-none py-3 custom-scrollbar"
                rows={1}
              />
              <button 
                onClick={handleSend}
                disabled={!input.trim() || isStreaming}
                className="p-3 md:p-4 rounded-2xl bg-primary text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-primary/90 transition-colors flex-shrink-0 mb-1"
              >
                <Send className="w-5 h-5" />
              </button>
            </div>
            <p className="text-center text-[10px] text-white/30 mt-2 pb-14 md:pb-0">
              Isha can make mistakes. Consider verifying important information.
            </p>
          </div>
        </div>
        
        {/* Mobile Sidebar Overlay */}
        {sidebarOpen && (
          <div 
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-30 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}
      </div>
    </PageLayout>
  );
}

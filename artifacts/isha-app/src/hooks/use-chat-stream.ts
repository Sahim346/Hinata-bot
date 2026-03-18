import { useState, useRef, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetConversationQueryKey } from "@workspace/api-client-react";

export function useChatStream() {
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const abortControllerRef = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();

  const streamMessage = useCallback(async (
    conversationId: number,
    content: string,
    model: string,
    onFinish?: () => void
  ) => {
    setIsStreaming(true);
    setStreamingContent("");
    
    abortControllerRef.current = new AbortController();

    try {
      const response = await fetch(`/api/chat/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, model }),
        signal: abortControllerRef.current.signal,
      });

      if (!response.ok) throw new Error("Failed to send message");
      if (!response.body) throw new Error("No response body");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let accumulated = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split("\n");

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const dataStr = line.slice(6);
            if (!dataStr.trim()) continue;
            
            try {
              const data = JSON.parse(dataStr);
              if (data.done) {
                break;
              } else if (data.content) {
                accumulated += data.content;
                setStreamingContent(accumulated);
              }
            } catch (e) {
              console.error("Failed to parse SSE chunk", e, dataStr);
            }
          }
        }
      }

      // Invalidate the conversation query to fetch the persisted messages
      queryClient.invalidateQueries({ queryKey: getGetConversationQueryKey(conversationId) });
      onFinish?.();
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        console.log('Stream aborted');
      } else {
        console.error("Streaming error:", error);
      }
    } finally {
      setIsStreaming(false);
      setStreamingContent("");
      abortControllerRef.current = null;
    }
  }, [queryClient]);

  const stopStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
  }, []);

  return { streamMessage, isStreaming, streamingContent, stopStream };
}

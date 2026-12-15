import { memo } from "react";
import Markdown from "react-markdown";

export const ConversationMarkdown = memo(function ConversationMarkdown({ text }: { text: string }) {
  return (
    <div className="space-y-2 break-words text-body-sm leading-relaxed [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-surface [&_code]:px-1 [&_code]:font-mono [&_code]:text-caption [&_h1]:font-bold [&_h2]:font-bold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-control [&_pre]:border [&_pre]:border-line [&_pre]:bg-surface [&_pre]:p-3 [&_ul]:list-disc [&_ul]:pl-5">
      <Markdown skipHtml disallowedElements={["img", "a"]} unwrapDisallowed>
        {text}
      </Markdown>
    </div>
  );
});

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** 导入来源不可信。禁用原始 HTML 和外部图片请求，链接仅作文字展示。 */
export default function KnowledgePreview({ text }: { text: string }) {
  return (
    <div className="knowledge-preview">
      <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={{
        img: ({ alt }) => alt || null,
        a: ({ children }) => <span>{children}</span>,
        table: ({ children }) => <div className="knowledge-table"><table>{children}</table></div>,
      }}>{text}</ReactMarkdown>
    </div>
  );
}

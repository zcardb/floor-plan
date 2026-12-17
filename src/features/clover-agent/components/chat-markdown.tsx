import { memo, useDeferredValue } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const components: Components = {
  // 只展示用户主动上传的图片，不向模型返回的任意地址发送请求。
  img: ({ alt }) => alt || null,
  a: ({ href, children }) => href && /^https?:\/\//i.test(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <>{children}</>,
  table: ({ children }) => <div className="clover-table"><table>{children}</table></div>,
};

const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <ReactMarkdown skipHtml components={components} remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>;
});

export default function ChatMarkdown({ text }: { text: string }) {
  return <Markdown text={useDeferredValue(text)} />;
}

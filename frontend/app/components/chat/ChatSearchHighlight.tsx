import { Fragment } from "react";
import { splitByQuery } from "./chatHistorySearchModel";

/** 把命中的关键字切出来单独标记，不使用 innerHTML；没有关键字时原样输出。 */
export function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  return <>{splitByQuery(text, query).map((part, index) => part.hit
    ? <mark key={index} className="chat-search-mark">{part.text}</mark>
    : <Fragment key={index}>{part.text}</Fragment>)}</>;
}
